import Razorpay from 'razorpay'
import config from '../../config/index.js'
import prisma from '../../db/client.js'

const razorpay = new Razorpay({
    key_id: config.RAZORPAY_KEY_ID,
    key_secret: config.RAZORPAY_KEY_SECRET
})

export const syncRefunds = async (contractId) =>
    prisma.$transaction(
        async (tx) => {
            const [{ locked }] = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(hashtext(${contractId})) AS locked`
            if (!locked) return { refunded: 0, skipped: 'ANOTHER_SYNC_RUNNING' }

            const funding = await tx.transaction.findUnique({
                where: { idempotencyKey: `escrow_funded_${contractId}` }
            })
            const paymentId = funding?.meta?.razorpayPaymentId
            if (!paymentId) return { refunded: 0 }

            const rows = await tx.transaction.findMany({ where: { contractId, type: 'REFUNDED' } })
            const owedPaise = rows.reduce((sum, t) => sum + Math.round(Number(t.amount) * 100), 0)

            const payment = await razorpay.payments.fetch(paymentId)
            const diff = owedPaise - payment.amount_refunded
            if (diff <= 0) return { refunded: 0 }

            await razorpay.payments.refund(paymentId, {
                amount: diff,
                notes: { reason: 'LEDGER_REFUND_SYNC', contractId }
            })
            return { refunded: diff / 100 }
        },
        { timeout: 30000, maxWait: 5000 }
    )