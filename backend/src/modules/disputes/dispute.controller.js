import {
    createDispute, addEvidence, getDispute, getUserDisputes,
    getAdminQueue, appealProposal, resolveDispute
} from './dispute.service.js'

// One place for the try/catch every handler used to repeat
const wrap = (fn, okStatus = 200) => async (req, res) => {
    try {
        res.status(okStatus).json(await fn(req))
    } catch (error) {
        res.status(400).json({ error: error.message })
    }
}

export const create = wrap((req) => createDispute(req.user.id, req.body), 201)
export const getAll = wrap((req) => getUserDisputes(req.user.id))
export const getOne = wrap((req) => getDispute(req.params.id, req.user.id))
export const addEvidenceHandler = wrap((req) => addEvidence(req.user.id, req.params.id, req.body), 201)
export const appeal = wrap((req) => appealProposal(req.user.id, req.params.id, req.body))
export const adminQueue = wrap(() => getAdminQueue())
export const resolve = wrap((req) => resolveDispute(req.params.id, req.user.id, req.body))