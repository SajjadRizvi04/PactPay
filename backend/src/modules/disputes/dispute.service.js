import prisma from '../../db/client.js'
import config from '../../config/index.js'
import { transitionContract, transitionMilestone } from '../contracts/contract.statemachine.js'
import { getEscrowBalance } from '../payments/ledger.service.js'
import { syncRefunds } from '../payments/refund.service.js'
import { EVIDENCE_LIMITS, validateEvidenceUrl, losingPartyId } from './dispute.rules.js'

const HOUR = 60 * 60 * 1000
const ADMIN_RESOLVABLE = ['UNDER_REVIEW', 'AWAITING_ACCEPTANCE']

const isParty = (contract, userId) => contract.clientId === userId || contract.freelancerId === userId

const isAdmin = async (userId) => {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } })
    return user?.role === 'ADMIN'
}

const canUserAppeal = (dispute, userId) =>
    dispute.status === 'AWAITING_ACCEPTANCE' &&
    !dispute.appealedById &&
    !!dispute.appealDeadline &&
    dispute.appealDeadline > new Date() &&
    !!dispute.aiProposal?.resolution &&
    losingPartyId(dispute.aiProposal.resolution, dispute.contract) === userId

// ---------------------------------------------------------------- create

export const createDispute = async (userId, { contractId, milestoneId, reason, description }) => {
    const contract = await prisma.contract.findUnique({ where: { id: contractId } })
    if (!contract) throw new Error('No contract found')
    if (!isParty(contract, userId)) throw new Error('Unauthorized')

    const milestone = await prisma.milestone.findUnique({ where: { id: milestoneId } })
    if (!milestone || milestone.contractId !== contractId) {
        throw new Error('Milestone does not belong to this contract')
    }

    const contractNext = transitionContract(contract.status, 'DISPUTED')
    const milestoneNext = transitionMilestone(milestone.status, 'DISPUTED')

    return prisma.$transaction(async (tx) => {
        const lockedContract = await tx.contract.updateMany({
            where: { id: contractId, status: 'IN_PROGRESS' },
            data: { status: contractNext }
        })
        if (lockedContract.count === 0) throw new Error('Contract state changed, try again')

        const moved = await tx.milestone.updateMany({
            where: { id: milestoneId, status: milestone.status },
            data: { status: milestoneNext }
        })
        if (moved.count === 0) throw new Error('Milestone state changed, try again')

        return tx.dispute.create({
            data: {
                contractId,
                milestoneId,
                reason,
                description,
                raisedById: userId,
                evidenceDeadline: new Date(Date.now() + config.DISPUTE_EVIDENCE_HOURS * HOUR)
            }
        })
    })
}

// ---------------------------------------------------------------- evidence

export const addEvidence = async (userId, disputeId, { content, url }) => {
    const dispute = await prisma.dispute.findUnique({
        where: { id: disputeId },
        include: { contract: true }
    })
    if (!dispute) throw new Error('Dispute not found')
    if (!isParty(dispute.contract, userId)) throw new Error('Unauthorized')

    const closed = new Error('The evidence window for this dispute is closed')
    if (dispute.status !== 'OPEN') throw closed
    const deadline =
        dispute.evidenceDeadline ?? new Date(dispute.createdAt.getTime() + config.DISPUTE_EVIDENCE_HOURS * HOUR)
    if (deadline <= new Date()) throw closed

    if (url && !validateEvidenceUrl(url)) throw new Error('Evidence link must be a valid https URL')

    const count = await prisma.disputeEvidence.count({ where: { disputeId, authorId: userId } })
    if (count >= EVIDENCE_LIMITS.maxItemsPerUser) throw new Error('Evidence limit reached')

    return prisma.disputeEvidence.create({
        data: { disputeId, authorId: userId, content, url: url ?? null }
    })
}

// ---------------------------------------------------------------- read

export const getDispute = async (disputeId, userId) => {
    const dispute = await prisma.dispute.findUnique({
        where: { id: disputeId },
        include: {
            contract: true,
            milestone: true,
            evidence: { orderBy: { createdAt: 'asc' } }
        }
    })
    if (!dispute) throw new Error('Dispute not found')
    if (!(await isAdmin(userId)) && !isParty(dispute.contract, userId)) throw new Error('Unauthorized')
    return { ...dispute, canAppeal: canUserAppeal(dispute, userId) }
}

export const getUserDisputes = async (userId) => {
    const admin = await isAdmin(userId)
    return prisma.dispute.findMany({
        where: admin ? {} : { contract: { OR: [{ clientId: userId }, { freelancerId: userId }] } },
        include: { contract: true, milestone: true },
        orderBy: { createdAt: 'desc' }
    })
}

export const getAdminQueue = () =>
    prisma.dispute.findMany({
        where: {
            status: 'UNDER_REVIEW',
            OR: [{ escalationReason: null }, { escalationReason: { not: 'AI_PROCESSING' } }]
        },
        include: { contract: true, milestone: true, evidence: { orderBy: { createdAt: 'asc' } } },
        orderBy: { createdAt: 'asc' }
    })

// ---------------------------------------------------------------- appeal

export const appealProposal = async (userId, disputeId, { statement }) => {
    const dispute = await prisma.dispute.findUnique({
        where: { id: disputeId },
        include: { contract: true }
    })
    if (!dispute) throw new Error('Dispute not found')
    if (!isParty(dispute.contract, userId)) throw new Error('Unauthorized')
    if (dispute.status !== 'AWAITING_ACCEPTANCE') throw new Error('There is no proposal to appeal')
    if (!dispute.appealDeadline || dispute.appealDeadline <= new Date()) throw new Error('The appeal window is closed')
    if (!canUserAppeal(dispute, userId)) {
        throw new Error('Only the party the proposal went against can appeal it')
    }

    await prisma.$transaction(async (tx) => {
        const moved = await tx.dispute.updateMany({
            where: {
                id: disputeId,
                status: 'AWAITING_ACCEPTANCE',
                appealedById: null,
                appealDeadline: { gt: new Date() }
            },
            data: { status: 'UNDER_REVIEW', appealedById: userId, escalationReason: 'APPEALED' }
        })
        if (moved.count === 0) throw new Error('The appeal window is closed')
        await tx.disputeEvidence.create({
            data: { disputeId, authorId: userId, kind: 'APPEAL', content: statement }
        })
    })

    return prisma.dispute.findUnique({ where: { id: disputeId } })
}

// ---------------------------------------------------------------- resolution core

const postLedger = async (tx, data) => {
    try {
        return await tx.transaction.create({ data })
    } catch (e) {
        if (e.code === 'P2002') throw new Error('This amount was already settled on the ledger')
        throw e
    }
}

/**
 * The ONLY place a dispute becomes final. Used by the arbiter and by the worker.
 * Moves the milestone amount (never the contract total), decides the contract's next status
 * from the milestones that are really left, and refunds the client through Razorpay.
 *
 * claim: extra `where` conditions the dispute must still satisfy, so exactly one caller wins.
 */
export const executeResolution = async ({ disputeId, resolution, notes, resolvedById, source, claim }) => {
    const dispute = await prisma.dispute.findUnique({ where: { id: disputeId } })
    if (!dispute) throw new Error('Dispute not found')

    const { contractId, milestoneId } = dispute
    const clientWins = resolution === 'RESOLVED_CLIENT'

    await prisma.$transaction(async (tx) => {
        const claimed = await tx.dispute.updateMany({
            where: { id: disputeId, ...claim },
            data: {
                status: resolution,
                resolution: notes,
                resolvedAt: new Date(),
                resolvedById,
                resolutionSource: source,
                escalationReason: null
            }
        })
        if (claimed.count === 0) {
            throw new Error('This dispute is not awaiting a decision (already resolved, or still in its evidence window)')
        }

        const balance = await getEscrowBalance(contractId, tx)
        let nextContract

        if (milestoneId) {
            const milestone = await tx.milestone.findUnique({ where: { id: milestoneId } })
            const amount = Number(milestone.amount)
            if (balance < amount) throw new Error('Escrow balance is lower than the milestone amount')

            const nextMilestone = transitionMilestone('DISPUTED', clientWins ? 'REFUNDED' : 'APPROVED')
            const moved = await tx.milestone.updateMany({
                where: { id: milestoneId, status: 'DISPUTED' },
                data: { status: nextMilestone }
            })
            if (moved.count === 0) throw new Error('Milestone is not in dispute')

            await postLedger(
                tx,
                clientWins
                    ? {
                          type: 'REFUNDED', amount, contractId, milestoneId,
                          idempotencyKey: `dispute_resolved_refund_${disputeId}`,
                          meta: { disputeId, resolvedById, source }
                      }
                    : {
                          type: 'MILESTONE_RELEASED', amount, contractId, milestoneId,
                          idempotencyKey: `milestone_released_${milestoneId}`,   // same key as client + ghost release
                          meta: { disputeId, resolvedById, source }
                      }
            )

            const all = await tx.milestone.findMany({ where: { contractId } })
            const settled = all.every((m) => ['APPROVED', 'REFUNDED'].includes(m.status))
            const anyApproved = all.some((m) => m.status === 'APPROVED')
            nextContract = settled ? (anyApproved ? 'COMPLETED' : 'CANCELLED') : 'IN_PROGRESS'
        } else {
            // Contract-level (ghost) dispute
            if (clientWins && balance > 0) {
                await postLedger(tx, {
                    type: 'REFUNDED', amount: balance, contractId,
                    idempotencyKey: `dispute_resolved_refund_${disputeId}`,
                    meta: { disputeId, resolvedById, source, reason: 'FREELANCER_ABANDONED' }
                })
            }
            nextContract = clientWins ? 'CANCELLED' : 'IN_PROGRESS'
        }

        transitionContract('DISPUTED', nextContract)
        const contractMoved = await tx.contract.updateMany({
            where: { id: contractId, status: 'DISPUTED' },
            data: { status: nextContract }
        })
        if (contractMoved.count === 0) throw new Error('Contract is not in dispute')
    })

    // Money goes back to the client's card only after the DB is consistent.
    // If this fails the ledger is already right; the worker sweep (or /payments/reconcile) retries it.
    let refundWarning
    if (clientWins) {
        try {
            await syncRefunds(contractId)
        } catch (e) {
            console.error('REFUND SYNC FAILED', contractId, e)
            refundWarning = 'Dispute resolved, but the Razorpay refund failed. It will be retried automatically.'
        }
    }

    const updated = await prisma.dispute.findUnique({ where: { id: disputeId } })
    return refundWarning ? { ...updated, refundWarning } : updated
}

// ---------------------------------------------------------------- arbiter

export const resolveDispute = async (disputeId, adminId, { resolution, notes }) => {
    // Checked here as well as in the route middleware, so a route that forgets requireAdmin is still safe
    if (!(await isAdmin(adminId))) throw new Error('Admin only')

    const dispute = await prisma.dispute.findUnique({
        where: { id: disputeId },
        include: { contract: true }
    })
    if (!dispute) throw new Error('Dispute not found')
    if (isParty(dispute.contract, adminId)) throw new Error('A party to the contract cannot arbitrate it')

    return executeResolution({
        disputeId,
        resolution,
        notes,
        resolvedById: adminId,
        source: 'ADMIN',
        claim: { status: { in: ADMIN_RESOLVABLE } }
    })
}