const ASSETS = "ETH|WETH|USDC|USDT|DAI|WBTC|LINK|WBNB";
const NEGATED = /\b(?:do\s+not|don't|dont|never)\s+(?:send|pay|transfer)\b/i;
const EXPLANATION = /\b(?:how\s+(?:do|can|would)\s+(?:i|you)|explain|example|documentation|code)\b/i;

export interface PaymentIntent {
  originalText: string;
  recipient: string;
  amount: string;
  asset: string;
}

function cleanRecipient(value: string): string {
  return value.trim().replace(/^(?:to\s+)/i, "").replace(/[.,!?]+$/, "").trim();
}

/** Parse only high-confidence imperative payment shapes. */
export function parsePaymentIntent(text: string): PaymentIntent | undefined {
  const input = text.trim();
  if (!input || input.startsWith("/") || NEGATED.test(input) || EXPLANATION.test(input)) return;

  const amountFirst = new RegExp(
    `^(?:please\\s+)?(?:send|pay|transfer)\\s+(\\d+(?:\\.\\d+)?)\\s*(${ASSETS})\\s+(?:to\\s+)?(.+?)$`,
    "i",
  ).exec(input);
  if (amountFirst) {
    const recipient = cleanRecipient(amountFirst[3]);
    if (recipient) {
      return {
        originalText: input,
        amount: amountFirst[1],
        asset: amountFirst[2].toUpperCase(),
        recipient,
      };
    }
  }

  const recipientFirst = new RegExp(
    `^(?:please\\s+)?(?:send|pay|transfer)\\s+(.+?)\\s+(\\d+(?:\\.\\d+)?)\\s*(${ASSETS})$`,
    "i",
  ).exec(input);
  if (recipientFirst) {
    const recipient = cleanRecipient(recipientFirst[1]);
    if (recipient) {
      return {
        originalText: input,
        recipient,
        amount: recipientFirst[2],
        asset: recipientFirst[3].toUpperCase(),
      };
    }
  }
}
