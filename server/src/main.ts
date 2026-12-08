// `npm run start -w server`: one process for the HTTP server (the setup API, public/dashboard APIs and
// the web app), the live catalog, the local Photon iMessage loop (PHOTON_IMESSAGE=1) and, when
// TELEGRAM_BOT_TOKEN is set, the Telegram loop. A missing setting turns its part off with a note naming
// the setting. Values are never logged.
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import debug from "debug";
import OpenAI from "openai";
import { AgentStore, createAgentRunner } from "./agents/index.ts";
import { botConfig } from "./bot/config.ts";
import { dmPortfolioBuilder } from "./bot/dm.ts";
import type { Executor } from "./bot/executor.ts";
import { createChatLoop } from "./bot/loop.ts";
import type { ChatLoop, LoopDeps, TabLoopDeps } from "./bot/loop.ts";
import { createDmChatResponder } from "./bot/dm-chat.ts";
import { createCatalystSearcher } from "./bot/lookup.ts";
import { ChatMembers } from "./bot/members.ts";
import { BotStorage, UnknownBotSchemaError } from "./bot/storage.ts";
import { createTelegram, telegramSignal, telegramUpdates } from "./bot/telegram.ts";
import { dmGroupId } from "./bot/transport.ts";
import { tabLines } from "./bot/tab-voice.ts";
import { httpConfig } from "./http/config.ts";
import { createDashboardApi } from "./http/dashboard-api.ts";
import { createPageMeta } from "./http/og.ts";
import { createPaymentsApi } from "./http/payments-api.ts";
import { createPublicApi, groupShareToken } from "./http/public-api.ts";
import { createHttpServer } from "./http/server.ts";
import { createTakeStudio } from "./http/takes.ts";
import { createWebTrade } from "./http/web-trade.ts";
import { IMessageStorage } from "./imessage/storage.ts";
import { createPhotonBridge } from "./imessage/bridge.ts";
import type { PhotonBridge } from "./imessage/bridge.ts";
import { createPhotonIMessage } from "./imessage/photon.ts";
import { chooseExecutor, createLiveExecution } from "./execution/live.ts";
import { ExecutionStorage } from "./execution/storage.ts";
import { createReceiptService } from "./receipts/index.ts";
import { clusterOf, explorerUrl } from "./receipts/memo.ts";
import { createPaymentService, createTabStore } from "./ledger/index.ts";
import { SocialStorage } from "./social/index.ts";
import { LockHeld, lockDatabase } from "./lock.ts";
import { readMarkets } from "./reader/markets.ts";
import { readBeliefs } from "./reader/reader.ts";
import { createTracker, liveQuotes } from "./tracking/tracker.ts";
import { LiveCatalogProvider } from "./venues/catalog.ts";
import { SpotPriceClient } from "./venues/spot.ts";
import { JupiterClient } from "./venues/jupiter.ts";
import { PhoenixClient } from "./venues/phoenix.ts";
import { createSetupApi } from "./wallets/api.ts";
import { ChatIdentities } from "./wallets/identities.ts";
import type { ChatApp } from "./wallets/identities.ts";
import { createPrivy, findSent, loadAuthorizationKey, signerIdsAtStartup, usdcBalance, verifiedMemberWallet, verifiedPrivyProfile } from "./wallets/privy.ts";
import { createSigner } from "./wallets/sign.ts";
import { WalletStorage } from "./wallets/storage.ts";

const off = (part: string, setting: string) => console.warn(`${part} is off: set ${setting}`);

const PAYMENT_FINALITY_POLL_MS = 5_000;
const RECONCILE_POLL_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 15_000;

async function run(): Promise<void> {
  // grammY polling debug output can include a failed request URL.
  debug.disable();
  const env = process.env;
  const dataDir = dirname(botConfig.databasePath);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const release = lockDatabase(join(dataDir, "focal.lock"));
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(botConfig.databasePath);
  } catch (error) {
    release();
    throw error;
  }
  const stops: (() => Promise<unknown>)[] = [];
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 5000");
    const wallets = new WalletStorage(db);
    const imessage = new IMessageStorage(db);
    const storage = new BotStorage(db);
    const identities = new ChatIdentities(db);
    const members = new ChatMembers(db, wallets, identities);
    // Orders go through the catalog's own Jupiter client, so they share its rate limit.
    const jupiter = new JupiterClient(db);
    const catalog = new LiveCatalogProvider(db, {}, {
      phoenix: new PhoenixClient(), events: jupiter, spot: new SpotPriceClient({ includeVerifiedRwas: true }),
    });
    const execution = new ExecutionStorage(db);
    const social = new SocialStorage(db);
    // Members' agents: kept from their DMs and the dashboard, checked by the agent runner, which only ever texts them.
    const agents = new AgentStore(db);
    // Production server runs live on-chain receipts and live execution only (fail closed if misconfigured).
    const liveEnv: NodeJS.ProcessEnv = { ...env, FOCAL_LIVE: "1" };
    const receipts = createReceiptService({ db, env: liveEnv, rpcUrl: env.SOLANA_RPC_URL?.trim() || null, logger: console });

    const privy = createPrivy();
    const ids = signerIdsAtStartup();
    if (!privy || !ids) off("Setup", "PRIVY_APP_ID and PRIVY_APP_SECRET, then run npm run privy:init");
    let authorizationKey: string | null = null;
    try {
      authorizationKey = loadAuthorizationKey();
    } catch {
      console.warn("focal's authorization key file is unreadable");
    }
    const choice = chooseExecutor({ env: liveEnv, privy, authorizationKey, ids });
    if (!choice.live) {
      throw new Error(`Live execution is required in production; missing: ${choice.missing ?? "live credentials"}`);
    }
    const live = createLiveExecution({
      db, wallets, basket: (offerId) => storage.basket(offerId), jupiter, quotes: catalog, choice,
    });
    const executor: Executor = live.executor;
    // Settle whatever a stop or ambiguous live confirmation left open, on startup and periodically.
    let reconcileStopped = false;
    let reconcileInFlight: Promise<unknown> | undefined;
    const runReconcile = () => {
      if (reconcileStopped || reconcileInFlight) return;
      reconcileInFlight = live.reconcile()
        .catch(() => console.warn("Reconciling live steps failed"))
        .finally(() => { reconcileInFlight = undefined; });
    };
    runReconcile();
    const reconcileTimer = setInterval(runReconcile, RECONCILE_POLL_MS);
    reconcileTimer.unref();
    stops.push(async () => {
      reconcileStopped = true;
      clearInterval(reconcileTimer);
      await reconcileInFlight;
    });
    console.info("Live execution is on");
    const publicUrl = env.FOCAL_PUBLIC_URL?.trim().replace(/\/+$/, "");
    if (!publicUrl) off("The setup link in chat", "FOCAL_PUBLIC_URL");
    const rpcUrl = env.SOLANA_RPC_URL?.trim() || null;
    const tabStore = createTabStore(db);
    // Unified Privy wallet payments: enabled automatically in live mainnet production unless explicitly turned off.
    const paymentSigner = privy && authorizationKey && ids
      ? createSigner({ storage: wallets, privy, authorizationKey, logger: console })
      : null;
    const paymentCluster = rpcUrl ? clusterOf(rpcUrl) : "mainnet-beta";
    const livePaymentsFlag = env.FOCAL_LIVE_PAYMENTS;
    const livePaymentsReady = Boolean(privy && paymentSigner && rpcUrl && paymentCluster === "mainnet-beta");
    const livePaymentsEnabled = livePaymentsFlag !== "0" && livePaymentsReady;
    if (livePaymentsFlag !== "0" && !livePaymentsReady) {
      const missing = [
        ...privy ? [] : ["PRIVY_APP_ID and PRIVY_APP_SECRET"],
        ...authorizationKey && ids ? [] : ["focal's signer (npm run privy:init)"],
        ...rpcUrl ? [] : ["SOLANA_RPC_URL"],
        ...rpcUrl && paymentCluster !== "mainnet-beta" ? ["a mainnet SOLANA_RPC_URL"] : [],
      ];
      off("Live USDC payments", missing.join(", "));
    }
    const payments = createPaymentService({
      store: tabStore,
      mode: "live",
      livePaymentsEnabled,
      publicUrl,
      rpcUrl,
      cluster: paymentCluster,
      lookupWallet: privy ? async (scope, memberHandle) => {
        if (scope.app === "demo") return null;
        const member = identities.member(scope.app, memberHandle);
        if (!member) return null;
        const stored = wallets.member(member);
        if (!stored) return null;
        const profile = await verifiedPrivyProfile(privy, stored.privyUserId);
        const available = profile.wallets ?? (profile.wallet ? [{ ...profile.wallet, imported: false }] : []);
        const active = available.find((w) => w.id === stored.walletId && w.address === stored.address) ?? profile.wallet;
        if (profile.handle !== member || !active) return null;
        return { privyUserId: profile.privyUserId, address: active.address };
      } : undefined,
      delegated: privy && paymentSigner ? {
        storage: wallets,
        signer: paymentSigner,
        lookupWallet: async (scope, memberHandle) => {
          if (scope.app === "demo") return null;
          const member = identities.member(scope.app, memberHandle);
          if (!member) return null;
          return verifiedMemberWallet(privy, wallets, member);
        },
        balanceMicros: (walletId) => usdcBalance(privy, walletId),
        findSent: (referenceId) => findSent(referenceId, env),
      } : undefined,
    });
    // Board links carry a key under this secret; without a set one, links last until the next restart.
    const rawShareSecret = env.FOCAL_SHARE_SECRET?.trim();
    if (!rawShareSecret) console.warn("Board links last only until a restart: set FOCAL_SHARE_SECRET");
    const shareSecret = rawShareSecret || randomBytes(32).toString("hex");
    const shareToken = (groupId: string) => groupShareToken(groupId, shareSecret);
    let reader: Pick<LoopDeps, "readBeliefs" | "readMarkets" | "lookupCatalyst" | "dmChat">;
    // The model a web portfolio build reads with; without a key, the deterministic theme engine builds it.
    let portfolioClient: OpenAI | null = null;
    if (env.OPENAI_API_KEY) {
      const client = new OpenAI({ logLevel: "off", maxRetries: 0 });
      portfolioClient = client;
      reader = {
        readBeliefs: (window, now) => readBeliefs(window, now, { client }),
        readMarkets: async (belief, candidates, now) => (await readMarkets(belief, candidates, now, { client })).relations,
        lookupCatalyst: createCatalystSearcher({ client }),
        dmChat: createDmChatResponder({ client }),
      };
    } else {
      off("Reading the chat", "OPENAI_API_KEY");
      reader = { readBeliefs: async () => [], readMarkets: async () => [] };
    }
    const loopDeps = (
      transport: LoopDeps["transport"],
      forecastScope?: LoopDeps["forecastScope"],
      tabExtras?: Pick<TabLoopDeps, "onGroupVerified">,
    ): LoopDeps => ({
      transport, storage, members, identities, wallets, executor, catalog, ...reader,
      setupUrl: publicUrl && `${publicUrl}/setup`, logger: console, receipts, social, execution, publicUrl,
      shareToken,
      // A DM's "balance": the wallet's USDC, read the way the dashboard reads it.
      ...privy && { balance: (walletId: string) => usdcBalance(privy, walletId).catch(() => null) },
      portfolioBuilder: dmPortfolioBuilder({ catalog, ...reader, portfolioClient, logger: console }),
      forecastScope,
      tabs: { store: tabStore, payments, app: transport.app, publicUrl, ...tabExtras },
      agents,
    });

    // iMessage: local macOS chat.db via Photon (PHOTON_IMESSAGE=1), or a remote Mac Photon bridge
    // (PHOTON_BRIDGE_SECRET) when hosted on Linux/Railway. Hosted messages.dev is deprecated.
    let startPhoton: (() => Promise<void>) | undefined;
    let photonBridge: PhotonBridge | undefined;
    const loops = new Map<ChatApp, ChatLoop>();
    const usePhoton = env.PHOTON_IMESSAGE === "1" || env.IMESSAGE_PROVIDER?.trim().toLowerCase() === "photon";
    const photonBridgeSecret = env.PHOTON_BRIDGE_SECRET?.trim();
    if (env.MESSAGES_DEV_API_KEY?.trim() || env.MESSAGES_DEV_WEBHOOK_SECRET?.trim() || env.MESSAGES_DEV_LINE?.trim()) {
      console.warn("messages.dev is deprecated and no longer started at runtime; use PHOTON_IMESSAGE=1 (local macOS Photon iMessage) instead.");
    }
    if (usePhoton) {
      try {
        const photon = createPhotonIMessage({
          storage: imessage,
          databasePath: env.PHOTON_CHAT_DB_PATH?.trim() || undefined,
          logger: console,
        });
        const loop: ChatLoop = createChatLoop(loopDeps(photon.transport, undefined, { onGroupVerified: photon.verifyGroup }));
        loops.set("imessage", loop);
        stops.push(() => photon.stop(), () => loop.stop());
        startPhoton = () => photon.start((event) => loop.receive(event)).then(() => {
          console.info("iMessage is on (Photon local chat.db)");
        }).catch((error: unknown) => {
          loops.delete("imessage");
          const message = error instanceof Error ? error.message : "unknown error";
          console.warn(`Photon iMessage failed to start (check macOS Full Disk Access for chat.db): ${message}`);
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "unknown error";
        console.warn(`Photon iMessage unavailable (check macOS Full Disk Access for chat.db): ${message}`);
      }
    } else if (photonBridgeSecret) {
      photonBridge = createPhotonBridge({ secret: photonBridgeSecret, logger: console });
      const loop: ChatLoop = createChatLoop(loopDeps(photonBridge.transport, undefined, { onGroupVerified: photonBridge.verifyGroup }));
      photonBridge.attach((event) => loop.receive(event));
      loops.set("imessage", loop);
      stops.push(() => photonBridge!.stop(), () => loop.stop());
      console.info("iMessage bridge is ready (waiting for Mac Photon relay)");
    } else {
      off("iMessage", "PHOTON_IMESSAGE=1 or PHOTON_BRIDGE_SECRET");
    }

    const takesDb = new DatabaseSync(join(dataDir, "takes.sqlite"));
    const takes = createTakeStudio({ db: takesDb, catalog: () => catalog, ...reader, receipts, members, portfolioClient, includeSeeded: false });

    const groupSource = { db, members, catalog, execution, social, receipts, identities };
    const publicApi = createPublicApi({
      ...groupSource, takes, shareSecret, rpcUrl: env.SOLANA_RPC_URL,
      liveMarkets: () => ({ catalog: catalog.forTime(Date.now()), source: "live" }),
    });
    const dashboardApi = createDashboardApi({
      source: { ...groupSource, storage, calls: members },
      trade: createWebTrade({ storage, members, identities, wallets, executor, catalog, social, execution }),
      wallets, identities, privy, live: choice.live, agents,
    });
    const paymentsApi = createPaymentsApi({
      store: tabStore,
      payments,
      members,
      identities,
      privy,
      cluster: rpcUrl ? clusterOf(rpcUrl) : "mainnet-beta",
    });

    const imessageHandle = env.FOCAL_IMESSAGE_HANDLE?.trim() || env.IMESSAGE_HANDLE?.trim() || null;
    let telegramUsername: string | null = env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "") || null;
    const service = createHttpServer({
      storage: imessage,
      setupApi: createSetupApi({
        storage: wallets,
        identities,
        privy,
        ids,
        contact: () => ({
          imessage: { enabled: loops.has("imessage") && (!photonBridge || photonBridge.connected()), handle: imessageHandle },
          telegram: { enabled: loops.has("telegram"), username: telegramUsername },
        }),
        suggestedName: (handle) => members.knownName(handle),
      }),
      publicApi,
      dashboardApi,
      paymentsApi,
      photonBridge,
      pageMeta: createPageMeta({ source: groupSource, takes }),
      publicUrl,
      webRoot: httpConfig.webRoot,
    });

    let telegram: Promise<void> | undefined;
    const token = env.TELEGRAM_BOT_TOKEN?.trim();
    if (token) {
      const { bot, transport, listen } = createTelegram(token, console, { concurrent: true });
      const loop = createChatLoop(loopDeps(transport, "telegram"));
      listen((event) => loop.receive(event));
      loops.set("telegram", loop);
      const startup = new AbortController();
      stops.push(async () => {
        startup.abort();
        await bot.stop();
      }, () => loop.stop());
      telegram = bot.init(telegramSignal(startup.signal)).then(() => {
        if (bot.botInfo?.username) telegramUsername = bot.botInfo.username;
        return startup.signal.aborted ? undefined : bot.start({ allowed_updates: [...telegramUpdates] });
      }).catch(() => {
        if (!startup.signal.aborted) console.warn("Telegram stopped after a startup or polling failure");
      });
    }

    const tracker = createTracker({
      db, members, quotes: liveQuotes(catalog, jupiter), posters: (app) => loops.get(app), logger: console,
      social, forecastScope: "telegram",
      boardUrl: publicUrl ? (groupId) => `${publicUrl}/g/${encodeURIComponent(groupId)}?k=${encodeURIComponent(shareToken(groupId))}` : undefined,
    });
    // An agent's alert goes to the member's iMessage DM; with iMessage off, it waits for a start that has it.
    const agentRunner = createAgentRunner({
      store: agents, catalog, lookup: reader.lookupCatalyst, logger: console,
      dashboardUrl: publicUrl && `${publicUrl}/dashboard`,
      hasActiveWallet: (handle) => wallets.member(handle)?.signer === "active",
      sendDm: async (handle, text, link) => {
        const loop = loops.get("imessage");
        return loop !== undefined && !loop.stopped && loop.notify(dmGroupId("imessage", handle), text, link);
      },
    });
    catalog.start();
    if (startPhoton) void startPhoton();
    tracker.start();
    agentRunner.start();
    stops.push(() => agentRunner.stop(), () => tracker.stop(), () => catalog.stop(), () => service.close(), async () => takesDb.close());

    if (livePaymentsEnabled) {
      let paymentPollStopped = false;
      let paymentPollInFlight: Promise<void> | undefined;
      const pollPendingPayments = () => {
        if (paymentPollStopped || paymentPollInFlight) return;
        paymentPollInFlight = (async () => {
          const settled = await payments.reconcilePendingUsdc();
          for (const { settlement, explorerUrl: txUrl } of settled) {
            if (settlement.status !== "settled") continue;
            console.info("USDC payment settled on chain", {
              settlementId: settlement.id,
              app: settlement.app,
              groupId: settlement.groupId,
              signature: settlement.signature,
            });
            if (settlement.app !== "imessage" && settlement.app !== "telegram") continue;
            const loop = loops.get(settlement.app);
            if (!loop || loop.stopped) continue;
            const nameOf = members.names(settlement.app, settlement.groupId);
            const payer = nameOf(settlement.payerHandle);
            const payee = nameOf(settlement.payeeHandle);
            const remainingCents =
              tabStore.getPairBalance(settlement, settlement.payerHandle, settlement.payeeHandle, Date.now())?.amountCents ?? 0n;
            const text = tabLines.finalizedOnChain(
              payer, payee, settlement.amountCents, settlement.purpose, settlement.note ?? undefined, remainingCents,
            );
            const link = txUrl
              ?? (settlement.signature ? explorerUrl(settlement.signature, tabStore.loadUsdc(settlement.id)?.cluster ?? paymentCluster) : null);
            try {
              await loop.announce(settlement.groupId, text, settlement.replyMessageId ?? undefined);
              if (link) await loop.announce(settlement.groupId, link);
            } catch {
              console.warn("Failed to post finalized USDC payment confirmation", {
                settlementId: settlement.id,
                groupId: settlement.groupId,
              });
            }
          }
        })().catch(() => {
          console.warn("Reconciling pending USDC payments failed");
        }).finally(() => {
          paymentPollInFlight = undefined;
        });
      };
      pollPendingPayments();
      const paymentPollTimer = setInterval(pollPendingPayments, PAYMENT_FINALITY_POLL_MS);
      paymentPollTimer.unref();
      stops.push(async () => {
        paymentPollStopped = true;
        clearInterval(paymentPollTimer);
        await paymentPollInFlight;
      });
      console.info("Live USDC wallet payments are on");
    }

    let stopping: Promise<unknown> | undefined;
    const stop = () => {
      // Stop components sequentially (transports before loops, loops before storage/HTTP) with a bounded deadline.
      stopping ??= Promise.race([
        (async () => {
          for (const part of stops) await Promise.resolve().then(part).catch(() => {});
        })(),
        new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS).unref()),
      ]);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    try {
      await new Promise<void>((resolve, reject) => {
        service.server.once("close", resolve);
        service.server.once("error", reject);
        service.server.listen(httpConfig.port, httpConfig.host, () => {
          console.info(`focal listening on ${httpConfig.host}:${httpConfig.port}`);
        });
      });
    } finally {
      stop();
      await stopping;
      await telegram;
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  } finally {
    db.close();
    release();
  }
}

try {
  await run();
} catch (error) {
  const safeMessage = error instanceof UnknownBotSchemaError || error instanceof LockHeld || (error instanceof Error && error.message.startsWith("Live execution is required"))
    ? error.message
    : "focal stopped after a startup failure";
  console.error(safeMessage);
  process.exitCode = 1;
}
