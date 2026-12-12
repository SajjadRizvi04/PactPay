import { Router } from 'express'
import {
    create, getAll, getOne, addEvidenceHandler, appeal, adminQueue, resolve
} from './dispute.controller.js'
import { authenticate } from '../../middleware/auth.middleware.js'
import { requireAdmin } from '../../middleware/admin.middleware.js'
import { validate } from '../../middleware/validate.middleware.js'
import {
    createDisputeSchema, addEvidenceSchema, appealSchema, resolveDisputeSchema
} from './dispute.schema.js'

const router = Router()

router.post('/', authenticate, validate(createDisputeSchema), create)
router.get('/', authenticate, getAll)
router.get('/admin/queue', authenticate, requireAdmin, adminQueue)   // must stay above /:id
router.get('/:id', authenticate, getOne)
router.post('/:id/evidence', authenticate, validate(addEvidenceSchema), addEvidenceHandler)
router.post('/:id/appeal', authenticate, validate(appealSchema), appeal)
router.patch('/:id/resolve', authenticate, requireAdmin, validate(resolveDisputeSchema), resolve)

export default router