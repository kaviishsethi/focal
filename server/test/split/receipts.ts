// Synthetic receipts for the receipt eval, rendered deterministically from SVG. Each one also has the read a perfect
// model would return, so a test can check the labels themselves give the expected outcome.
import { Resvg } from "@resvg/resvg-js";
import type { ModelReceipt } from "../../src/split/types.ts";

type Line = [quantity: number, label: string, amount: string];

export interface SyntheticReceipt {
  id: string;
  split: "train" | "heldout";
  covers: string;
  style: "clean" | "blurry" | "faint";
  // "either": a correct read or a rejection both pass; a wrong read that is accepted never does.
  expect: "accept" | "reject" | "either";
  merchant: string;
  lines: Line[];
  tax: [string, string][];
  fees: [string, string][];
  tip: string | null;
  // Printed values that differ from what the lines add up to, to make a receipt that doesn't add up.
  printed?: { subtotal?: string | null; total?: string };
}

const cents = (amount: string) => Math.round(Number(amount) * 100);
const money = (value: number) => (value / 100).toFixed(2);

export const receipts: SyntheticReceipt[] = [
  {
    id: "diner", split: "train", covers: "clean", style: "clean", expect: "accept", merchant: "Lucky Star Diner",
    lines: [[1, "Cheeseburger", "12.50"], [1, "Fries", "4.25"], [1, "Chocolate Shake", "6.00"]],
    tax: [["Tax", "2.02"]], fees: [], tip: null,
  },
  {
    id: "coffee", split: "heldout", covers: "clean", style: "clean", expect: "accept", merchant: "Corner Coffee Co",
    lines: [[1, "Oat Latte", "5.25"], [1, "Almond Croissant", "4.50"], [1, "Drip Coffee", "3.00"]],
    tax: [["Tax", "1.13"]], fees: [], tip: null,
  },
  {
    id: "thai", split: "train", covers: "tax and tip", style: "clean", expect: "accept", merchant: "Thai Basil",
    lines: [[1, "Pad Thai", "16.00"], [1, "Green Curry", "17.50"], [1, "Spring Rolls", "8.00"], [2, "Thai Iced Tea", "9.00"]],
    tax: [["Tax", "4.48"]], fees: [], tip: "10.10",
  },
  {
    id: "harbor", split: "heldout", covers: "two taxes, a service charge and a tip", style: "clean", expect: "accept",
    merchant: "Harbor Grill",
    lines: [[1, "Clam Chowder", "9.00"], [1, "Fish Tacos", "18.00"], [2, "IPA", "16.00"], [1, "Key Lime Pie", "8.50"]],
    tax: [["State Tax 6.25%", "3.22"], ["City Tax 1%", "0.52"]], fees: [["Service Charge 18%", "9.27"]], tip: "5.00",
  },
  {
    id: "taqueria", split: "train", covers: "quantity lines", style: "clean", expect: "accept", merchant: "Taqueria Sol",
    lines: [[3, "Tacos al Pastor", "13.50"], [2, "Modelo", "14.00"], [1, "Guacamole", "7.25"], [1, "Horchata", "3.75"]],
    tax: [["Tax", "3.42"]], fees: [], tip: null,
  },
  {
    id: "dragon", split: "heldout", covers: "long", style: "clean", expect: "accept", merchant: "Golden Dragon",
    lines: [
      [1, "Hot & Sour Soup", "6.50"], [2, "Egg Roll", "5.00"], [1, "Crab Rangoon", "7.95"], [1, "General Tso Chicken", "15.95"],
      [1, "Beef Broccoli", "16.50"], [1, "Kung Pao Shrimp", "18.25"], [1, "Ma Po Tofu", "13.75"], [1, "Dan Dan Noodles", "12.50"],
      [1, "Vegetable Lo Mein", "11.25"], [1, "Fried Rice", "9.50"], [1, "Steamed Rice", "2.50"], [1, "Walnut Shrimp", "19.95"],
      [1, "Peking Duck Half", "32.00"], [3, "Tsingtao", "19.50"], [1, "Jasmine Tea", "4.00"], [1, "Mango Pudding", "6.75"],
    ],
    tax: [["Tax", "17.92"]], fees: [], tip: null,
  },
  {
    id: "anchor", split: "train", covers: "long, with a tip", style: "clean", expect: "accept", merchant: "The Anchor",
    lines: [
      [2, "Draft Lager", "14.00"], [1, "Old Fashioned", "13.00"], [1, "Margarita", "12.00"], [3, "Well Tequila", "21.00"],
      [1, "Nachos Grande", "14.50"], [1, "Buffalo Wings", "13.50"], [1, "Sliders", "12.75"], [1, "Truffle Fries", "9.00"],
      [1, "Pretzel Bites", "8.25"], [1, "Club Soda", "2.00"], [1, "Hard Cider", "7.50"], [1, "Espresso Martini", "14.00"],
    ],
    tax: [["Tax", "12.65"]], fees: [], tip: "28.30",
  },
  {
    id: "pizza-off", split: "heldout", covers: "items don't add up to the subtotal", style: "clean", expect: "reject",
    merchant: "Pizza Palace",
    lines: [[1, "Margherita", "14.00"], [1, "Pepperoni", "16.00"], [1, "Garlic Knots", "6.00"]],
    tax: [["Tax", "3.73"]], fees: [], tip: null, printed: { subtotal: "42.00" },
  },
  {
    id: "noodle-off", split: "train", covers: "parts don't add up to the total", style: "clean", expect: "reject",
    merchant: "Noodle Bar",
    lines: [[1, "Tonkotsu Ramen", "15.00"], [1, "Pork Gyoza", "7.00"]],
    tax: [["Tax", "1.95"]], fees: [], tip: null, printed: { total: "28.95" },
  },
  {
    id: "bagels-blurry", split: "heldout", covers: "blurry and low contrast", style: "blurry", expect: "either",
    merchant: "Sunrise Bagels",
    lines: [[1, "Everything Bagel", "3.75"], [1, "Lox Spread", "6.50"], [2, "Coffee", "5.50"]],
    tax: [["Tax", "1.40"]], fees: [], tip: null,
  },
  {
    id: "salads-faint", split: "train", covers: "faint print", style: "faint", expect: "accept", merchant: "Green Leaf",
    lines: [[1, "Cobb Salad", "13.25"], [1, "Kale Caesar", "12.00"], [2, "Lemonade", "8.00"]],
    tax: [["Tax", "2.96"]], fees: [], tip: "6.65",
  },
  {
    id: "rusty-no-subtotal", split: "heldout", covers: "no subtotal line", style: "clean", expect: "accept", merchant: "The Rusty Nail",
    lines: [[2, "Draft Beer", "14.00"], [1, "Whiskey Sour", "12.00"], [1, "Wings", "13.50"]],
    tax: [["Tax", "3.52"]], fees: [], tip: null, printed: { subtotal: null },
  },
];

function sums(receipt: SyntheticReceipt) {
  const lineSum = receipt.lines.reduce((sum, [, , amount]) => sum + cents(amount), 0);
  const extras = [...receipt.tax, ...receipt.fees].reduce((sum, [, amount]) => sum + cents(amount), 0)
    + (receipt.tip === null ? 0 : cents(receipt.tip));
  const printedSubtotal = receipt.printed?.subtotal;
  const subtotal = printedSubtotal === undefined ? money(lineSum) : printedSubtotal;
  const total = receipt.printed?.total ?? money((subtotal === null ? lineSum : cents(subtotal)) + extras);
  return { subtotal, total };
}

// What a perfect read returns.
export function truth(receipt: SyntheticReceipt): ModelReceipt {
  const { subtotal, total } = sums(receipt);
  return {
    legible: true,
    merchant: receipt.merchant,
    currency: "USD",
    items: receipt.lines.map(([quantity, label, amount]) => ({ label, quantity, amount })),
    subtotal,
    tax: receipt.tax.map(([, amount]) => amount),
    tip: receipt.tip,
    fees: receipt.fees.map(([, amount]) => amount),
    total,
  };
}

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function receiptSvg(receipt: SyntheticReceipt): string {
  const { subtotal, total } = sums(receipt);
  const width = 400;
  const left = 24;
  const right = width - 24;
  const rows: string[] = [];
  let y = 48;
  const step = 24;
  const row = (label: string, amount?: string, bold = false) => {
    const weight = bold ? ` font-weight="bold"` : "";
    rows.push(`<text x="${left}" y="${y}"${weight}>${escape(label)}</text>`);
    if (amount !== undefined) rows.push(`<text x="${right}" y="${y}" text-anchor="end"${weight}>${escape(amount)}</text>`);
    y += step;
  };
  const rule = () => {
    rows.push(`<text x="${left}" y="${y}">${"-".repeat(36)}</text>`);
    y += step;
  };
  rows.push(`<text x="${width / 2}" y="${y}" text-anchor="middle" font-size="22" font-weight="bold">${escape(receipt.merchant.toUpperCase())}</text>`);
  y += step;
  rows.push(`<text x="${width / 2}" y="${y}" text-anchor="middle">418 Main St</text>`);
  y += step;
  rows.push(`<text x="${width / 2}" y="${y}" text-anchor="middle">12/01/2026  7:42 PM   Table 12</text>`);
  y += step * 1.5;
  rule();
  for (const [quantity, label, amount] of receipt.lines) row(quantity > 1 ? `${quantity} x ${label}` : label, amount);
  rule();
  if (subtotal !== null) row("Subtotal", subtotal);
  for (const [label, amount] of receipt.tax) row(label, amount);
  for (const [label, amount] of receipt.fees) row(label, amount);
  if (receipt.tip !== null) row("Tip", receipt.tip);
  row("TOTAL", total, true);
  rule();
  row("VISA ****4417");
  y += step * 0.5;
  rows.push(`<text x="${width / 2}" y="${y}" text-anchor="middle">THANK YOU</text>`);
  const height = y + 40;

  const [paper, ink] = receipt.style === "clean" ? ["#fbfaf6", "#1b1b1f"] : receipt.style === "faint" ? ["#f1ead9", "#b4ab98"] : ["#d9d6cf", "#7a7670"];
  const blur = receipt.style === "blurry" ? `<filter id="blur"><feGaussianBlur stdDeviation="1.6"/></filter>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `<defs>${blur}</defs><rect width="100%" height="100%" fill="${paper}"/>`
    + `<g font-family="Courier New, Courier, DejaVu Sans Mono, monospace" font-size="16" fill="${ink}"${blur ? ` filter="url(#blur)"` : ""}>`
    + `${rows.join("")}</g></svg>`;
}

export function renderReceipt(receipt: SyntheticReceipt): Buffer {
  const zoom = receipt.style === "blurry" ? 1 : 2;
  const png = new Resvg(receiptSvg(receipt), {
    fitTo: { mode: "zoom", value: zoom },
    font: { loadSystemFonts: true, defaultFontFamily: "Courier New" },
  }).render().asPng();
  return Buffer.from(png);
}
