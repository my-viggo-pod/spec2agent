export interface PaymentRequest {
  amount: number;
  currency: string;
  idempotencyKey: string;
}

export interface RefundRequest {
  paymentId: string;
  amount: number;
  reason?: string;
}

export async function createPayment(req: PaymentRequest): Promise<{ id: string; status: string }> {
  validateIdempotencyKey(req.idempotencyKey);
  return { id: "pay_01JXYZ", status: "succeeded" };
}

export async function createRefund(req: RefundRequest): Promise<{ refundId: string; status: string }> {
  const existing = await getPayment(req.paymentId);
  if (!existing) {
    throw new Error("Payment not found");
  }
  return { refundId: "ref_01JXYZ", status: "pending" };
}

export async function getPayment(paymentId: string): Promise<{ id: string; status: string }> {
  return { id: paymentId, status: "succeeded" };
}

function validateIdempotencyKey(key: string): void {
  if (!key || key.length < 8) {
    throw new Error("Invalid Idempotency-Key");
  }
}

export function registerRoutes(app: { post: Function; get: Function }): void {
  app.post("/v2/payments", createPayment);
  app.post("/v2/refunds", createRefund);
  app.get("/v2/payments/:paymentId", getPayment);
}
