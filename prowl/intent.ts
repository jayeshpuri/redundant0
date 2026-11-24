export interface PaymentIntent {
  originalText: string;
  recipient: string;
  amount: string;
  asset: string;
}

/** Bind the agent's interpretation of the user's payment request. */
export function bindPaymentIntent(
  originalText: string,
  fields: { recipient: string; amount: string; asset: string },
): PaymentIntent | undefined {
  const text = originalText.trim();
  const recipient = fields.recipient.trim();
  const amount = fields.amount.trim();
  const asset = fields.asset.trim().toUpperCase();
  if (!text || !recipient || !amount || !asset) return;
  return { originalText: text, recipient, amount, asset };
}
