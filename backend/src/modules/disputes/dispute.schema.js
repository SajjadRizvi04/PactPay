import { z } from 'zod'
import { EVIDENCE_LIMITS, validateEvidenceUrl } from './dispute.rules.js'

// GHOST_DETECTED is created by the worker only, never by a user
export const createDisputeSchema = z.object({
    contractId: z.string().uuid(),
    milestoneId: z.string().uuid(),
    reason: z.enum(['WORK_INCOMPLETE', 'WORK_NOT_AS_DESCRIBED', 'PAYMENT_DELAYED', 'OTHER']),
    description: z.string().min(10).max(EVIDENCE_LIMITS.maxContentChars)
})

export const addEvidenceSchema = z.object({
    content: z.string().min(10).max(EVIDENCE_LIMITS.maxContentChars),
    url: z.string().refine(validateEvidenceUrl, 'url must be a valid https link').optional()
})

export const appealSchema = z.object({
    statement: z.string().min(10).max(EVIDENCE_LIMITS.maxContentChars)
})

export const resolveDisputeSchema = z.object({
    resolution: z.enum(['RESOLVED_CLIENT', 'RESOLVED_FREELANCER']),
    notes: z.string().min(10).max(EVIDENCE_LIMITS.maxContentChars)
})