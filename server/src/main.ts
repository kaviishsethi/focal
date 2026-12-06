// `npm run start -w server`: one process for the HTTP server (messages.dev's iMessage webhooks, the setup
// API and the web app), the live catalog, the iMessage loop and, when TELEGRAM_BOT_TOKEN is set, the Telegram loop.
// A missing setting turns its part off with a note naming the setting. Values are never logged.
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import debug from "debug";
import OpenAI from "openai";
import { botConfig } from "./bot/config.ts";
import { PaperExecutor } from "./bot/executor.ts";
import type { Executor } from "./bot/executor.ts";
import { createChatLoop } from "./bot/loop.ts";
import type { ChatLoop, LoopDeps, TabLoopDeps } from "./bot/loop.ts";
import { createCatalystSearcher } from "./bot/lookup.ts";
import { ChatMembers } from "./bot/members.ts";
import { BotStorage, UnknownBotSchemaError } from "./bot/storage.ts";
import { createTelegram, telegramSignal, telegramUpdates } from "./bot/telegram.ts";
import { tabLines } from "./bot/tab-voice.ts";
import { httpConfig } from "./http/config.ts";
import { config as basketConfig } from "./basket/index.ts";
import type { Belief, EventBelief, EventMarket } from "./basket/index.ts";
import type { CatalogProvider } from "./bot/catalog.ts";
import { createDashboardApi } from "./http/dashboard-api.ts";
import { createDemoSessionPool, DemoCatalog, demoReader } from "./http/demo-sandbox.ts";
import { createPageMeta } from "./http/og.ts";
import { createPaymentsApi } from "./http/payments-api.ts";
import { createPublicApi, groupShareToken } from "./http/public-api.ts";
import { createHttpServer } from "./http/server.ts";
import { createTakeStudio } from "./http/takes.ts";
import { createWebTrade } from "./http/web-trade.ts";
import type { ChatWindow } from "./reader/types.ts";
import { MessagesDevClient } from "./imessage/client.ts";
import { handle } from "./imessage/handle.ts";
import { IMessageInbox } from "./imessage/inbox.ts";
import { webhookSecret } from "./imessage/signature.ts";
import { IMessageStorage } from "./imessage/storage.ts";
import { createIMessageTransport } from "./imessage/transport.ts";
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

async function run(): Promise<void> {
  // grammY polling debug output can include a failed request URL.
  debug.disable();
  const env = process.env;
  const dataDir = dirname(botConfig.databasePath);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const release = lockDatabase(join(dataDir, "bluff.lock"));
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(botConfig.databasePath);
  } catch (error) {
    release();
    throw error;
  }
  const stops: (() => Promise<unknown>)[] = [];
  try {
    db.exec("PRAGMA busy_timeout = 1000");
    const wallets = new WalletStorage(db);
    const imessage = new IMessageStorage(db);
    const storage = new BotStorage(db);
    const identities = new ChatIdentities(db);
    const members = new ChatMembers(db, wallets, identities);
    // Orders go through the catalog's own Jupiter client, so they share its rate limit.
    const jupiter = new JupiterClient(db);
    const catalog = new LiveCatalogProvider(db, {}, { phoenix: new PhoenixClient(), events: jupiter });
    const execution = new ExecutionStorage(db);
    const social = new SocialStorage(db);
    // Receipts commit locally at once and stamp on Solana when BLUFF_LIVE or BLUFF_RECEIPTS_LIVE is 1.
    const receipts = createReceiptService({ db, env, rpcUrl: env.SOLANA_RPC_URL?.trim() || null, logger: console });

    const privy = createPrivy();
    const ids = signerIdsAtStartup();
    if (!privy || !ids) off("Setup", "PRIVY_APP_ID and PRIVY_APP_SECRET, then run npm run privy:init");
    let authorizationKey: string | null = null;
    try {
      authorizationKey = loadAuthorizationKey();
    } catch {
      console.warn("Bluff's authorization key file is unreadable");
    }
    const choice = chooseExecutor({ env, privy, authorizationKey, ids });
    let executor: Executor;
    if (choice.live) {
      const live = createLiveExecution({
        db, wallets, basket: (offerId) => storage.basket(offerId), jupiter, quotes: catalog, choice,
      });
      executor = live.executor;
      // Settle whatever a stop left open; nothing new waits on it.
      void live.reconcile().catch(() => console.warn("Reconciling live steps failed"));
      console.info("Live execution is on");
    } else {
      if (choice.missing) off("Live execution", choice.missing);
      executor = new PaperExecutor(db, { perps: (now) => catalog.forTime(now).perps });
    }
    const publicUrl = env.BLUFF_PUBLIC_URL?.trim().replace(/\/+$/, "");
    if (!publicUrl) off("The setup link in chat", "BLUFF_PUBLIC_URL");
    const rpcUrl = env.SOLANA_RPC_URL?.trim() || null;
    const tabStore = createTabStore(db);
    // Unified Privy wallet payments: strictly opt-in via BLUFF_LIVE_PAYMENTS=1 (with live Privy wallets + signer +
    // mainnet RPC configured) so servers running paper trades can never move real USDC by accident.
    const paymentSigner = privy && authorizationKey && ids
      ? createSigner({ storage: wallets, privy, authorizationKey, logger: console })
      : null;
    const paymentCluster = rpcUrl ? clusterOf(rpcUrl) : "mainnet-beta";
    const livePaymentsReady = Boolean(privy && paymentSigner && rpcUrl && paymentCluster === "mainnet-beta");
    const livePaymentsEnabled = env.BLUFF_LIVE_PAYMENTS === "1" && livePaymentsReady;
    if (env.BLUFF_LIVE_PAYMENTS === "1" && !livePaymentsReady) {
      const missing = [
        ...privy ? [] : ["PRIVY_APP_ID and PRIVY_APP_SECRET"],
        ...authorizationKey && ids ? [] : ["Bluff's signer (npm run privy:init)"],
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
        if (profile.handle !== member || !profile.wallet) return null;
        return { privyUserId: profile.privyUserId, address: profile.wallet.address };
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
    if (!env.BLUFF_SHARE_SECRET?.trim()) console.warn("Board links last only until a restart: set BLUFF_SHARE_SECRET");
    const shareSecret = env.BLUFF_SHARE_SECRET?.trim() || randomBytes(32).toString("hex");
    const shareToken = (groupId: string) => groupShareToken(groupId, shareSecret);
    let reader: Pick<LoopDeps, "readBeliefs" | "readMarkets" | "lookupCatalyst">;
    if (env.OPENAI_API_KEY) {
      const client = new OpenAI({ logLevel: "off", maxRetries: 0 });
      reader = {
        readBeliefs: (window, now) => readBeliefs(window, now, { client }),
        readMarkets: async (belief, candidates, now) => (await readMarkets(belief, candidates, now, { client })).relations,
        lookupCatalyst: createCatalystSearcher({ client }),
      };
    } else {
      off("Reading the chat", "OPENAI_API_KEY");
      reader = { readBeliefs: async () => [], readMarkets: async () => [] };
    }
    const loopDeps = (
      transport: LoopDeps["transport"],
      tabExtras?: Pick<TabLoopDeps, "onGroupVerified">,
    ): LoopDeps => ({
      transport, storage, members, identities, wallets, executor, catalog, ...reader,
      setupUrl: publicUrl && `${publicUrl}/setup`, logger: console, receipts, social, execution, publicUrl,
      shareToken,
      tabs: { store: tabStore, payments, app: transport.app, publicUrl, ...tabExtras },
    });

    // iMessage through messages.dev: its API key, the webhook's signing secret, and Bluff's line.
    let secret: string | undefined;
    let inbox: IMessageInbox | undefined;
    let delivered: (() => void) | undefined;
    const loops = new Map<ChatApp, ChatLoop>();
    const line = env.MESSAGES_DEV_LINE?.trim();
    if (!env.MESSAGES_DEV_API_KEY?.trim()) off("iMessage", "MESSAGES_DEV_API_KEY");
    else if (!env.MESSAGES_DEV_WEBHOOK_SECRET?.trim()) off("iMessage", "MESSAGES_DEV_WEBHOOK_SECRET");
    else if (!line || !handle.safeParse(line).success) off("iMessage", "MESSAGES_DEV_LINE to Bluff's line, its +1… number or Apple ID");
    else {
      secret = webhookSecret();
      const messagesDev = createIMessageTransport(new MessagesDevClient(imessage, line), imessage);
      delivered = messagesDev.delivered;
      const loop: ChatLoop = createChatLoop(loopDeps(messagesDev.transport, { onGroupVerified: messagesDev.verifyGroup }));
      inbox = new IMessageInbox(imessage, async (event, eventId) => {
        const inbound = await messagesDev.inbound(event, eventId);
        if (inbound) await loop.receive(inbound);
      });
      loops.set("imessage", loop);
      stops.push(() => inbox!.stop(), () => loop.stop());
    }

    // /demo: each viewer gets their own sandbox on its own in-memory database, made on their first visit.
    const demo = createDemoSessionPool();
    stops.push(() => demo.stop());

    // The Take Studio prices with the live catalog while it's fresh and the demo's otherwise, and reads a take with
    // the demo's deterministic reader first, the model (when there's a key) for anything it doesn't know.
    const demoCatalog = new DemoCatalog(Date.now());
    const venuesNow = (): { provider: CatalogProvider; source: "live" | "demo" } => {
      const now = Date.now();
      const live = catalog.forTime(now);
      return live.perps.some((perp) => perp.mark !== null && perp.mark > 0n) && now - live.asOf <= basketConfig.maxCatalogAgeMs
        ? { provider: catalog, source: "live" } : { provider: demoCatalog, source: "demo" };
    };
    const studioCatalog = () => venuesNow().provider;
    const studioReader = {
      async readBeliefs(window: ChatWindow, now: number): Promise<Belief[]> {
        const known = await demoReader.readBeliefs(window);
        return known.length ? known : reader.readBeliefs(window, now).catch(() => []);
      },
      async readMarkets(belief: EventBelief, candidates: readonly EventMarket[], now: number) {
        const known = await demoReader.readMarkets(belief, candidates);
        return known.length ? known : reader.readMarkets(belief, candidates, now).catch(() => []);
      },
    };
    const takesDb = new DatabaseSync(join(dataDir, "takes.sqlite"));
    stops.push(async () => takesDb.close());
    const takes = createTakeStudio({ db: takesDb, catalog: studioCatalog, ...studioReader, receipts, members });

    const groupSource = { db, members, catalog, execution, social, receipts, identities };
    const publicApi = createPublicApi({
      ...groupSource, demo, takes, shareSecret, rpcUrl: env.SOLANA_RPC_URL,
      liveMarkets: () => {
        const { provider, source } = venuesNow();
        return { catalog: provider.forTime(Date.now()), source };
      },
    });
    const dashboardApi = createDashboardApi({
      source: { ...groupSource, storage, calls: members },
      trade: createWebTrade({ storage, members, identities, wallets, executor, catalog, social, execution }),
      wallets, identities, privy, live: choice.live, demo,
    });
    const paymentsApi = createPaymentsApi({
      store: tabStore,
      payments,
      members,
      identities,
      privy,
      cluster: rpcUrl ? clusterOf(rpcUrl) : "mainnet-beta",
    });

    const service = createHttpServer({
      storage: imessage,
      webhookSecret: secret,
      onAccepted: () => {
        delivered?.();
        inbox?.kick();
      },
      setupApi: createSetupApi({ storage: wallets, identities, privy, ids }),
      publicApi,
      dashboardApi,
      paymentsApi,
      pageMeta: createPageMeta({ source: groupSource, takes }),
      publicUrl,
      webRoot: httpConfig.webRoot,
    });

    let telegram: Promise<void> | undefined;
    const token = env.TELEGRAM_BOT_TOKEN?.trim();
    if (token) {
      const { bot, transport, listen } = createTelegram(token, console);
      const loop = createChatLoop(loopDeps(transport));
      listen((event) => loop.receive(event));
      loops.set("telegram", loop);
      const startup = new AbortController();
      stops.push(() => loop.stop(), async () => {
        startup.abort();
        await bot.stop();
      });
      telegram = bot.init(telegramSignal(startup.signal)).then(() => startup.signal.aborted
        ? undefined
        : bot.start({ allowed_updates: [...telegramUpdates] })).catch(() => {
        if (!startup.signal.aborted) console.warn("Telegram stopped after a startup or polling failure");
      });
    }

    const tracker = createTracker({
      db, members, quotes: liveQuotes(catalog, jupiter), posters: (app) => loops.get(app), logger: console,
      social,
    });
    catalog.start();
    inbox?.start();
    tracker.start();
    stops.push(() => tracker.stop(), () => catalog.stop(), () => service.close());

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
      stopping ??= Promise.allSettled(stops.map((part) => part()));
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    try {
      await new Promise<void>((resolve, reject) => {
        service.server.once("close", resolve);
        service.server.once("error", reject);
        service.server.listen(httpConfig.port, httpConfig.host, () => {
          console.info(`Bluff listening on ${httpConfig.host}:${httpConfig.port}`);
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
  console.error(error instanceof UnknownBotSchemaError || error instanceof LockHeld ? error.message : "Bluff stopped after a startup failure");
  process.exitCode = 1;
}
