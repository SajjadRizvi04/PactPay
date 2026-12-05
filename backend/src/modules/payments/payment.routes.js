import {Router} from 'express'
import { fundEscrowHandler,verifyAndFundEscrowHandler,refundPaymentHandler,releasePaymentHandler, reconcileHandler } from './payment.controller.js'
import {authenticate} from '../../middleware/auth.middleware.js'
import { validate } from '../../middleware/validate.middleware.js'
import {fundEscrowSchema, releasePaymentSchema, refundSchema, verifyPaymentSchema, reconcileSchema} from './payment.schema.js'
import { requireAdmin } from '../../middleware/admin.middleware.js'

const router = Router()

router.post('/fund',authenticate,validate(fundEscrowSchema),fundEscrowHandler)
router.post('/verify', authenticate, validate(verifyPaymentSchema),verifyAndFundEscrowHandler)
router.post('/release', authenticate, validate(releasePaymentSchema),releasePaymentHandler)
router.post('/refund', authenticate, validate(refundSchema), refundPaymentHandler)
router.post('/reconcile', authenticate, requireAdmin, validate(reconcileSchema), reconcileHandler)
export default router