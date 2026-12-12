import { describe, test, expect, beforeEach, vi } from 'vitest'
import express from 'express'
import request from 'supertest'

// Auth is faked: the "x-user" header plays the role of the decoded JWT
vi.mock('../src/middleware/auth.middleware.js', () => ({
    authenticate: (req, res, next) => {
        if (!req.headers['x-user']) return res.status(401).json({ error: 'No token' })
        req.user = { id: req.headers['x-user'] }
        next()
    }
}))
vi.mock('../src/db/client.js', () => ({
    default: { user: { findUnique: async ({ where }) => ({ role: where.id === 'admin' ? 'ADMIN' : 'CLIENT' }) } }
}))
vi.mock('../src/modules/disputes/dispute.service.js', () => ({
    createDispute: vi.fn(async () => ({ id: 'd1' })),
    addEvidence: vi.fn(async () => ({ id: 'e1' })),
    getDispute: vi.fn(async () => ({ id: 'd1' })),
    getUserDisputes: vi.fn(async () => []),
    getAdminQueue: vi.fn(async () => [{ id: 'q1' }]),
    appealProposal: vi.fn(async () => ({ id: 'd1' })),
    resolveDispute: vi.fn(async () => ({ id: 'd1', status: 'RESOLVED_CLIENT' }))
}))

import router from '../src/modules/disputes/dispute.routes.js'
import * as svc from '../src/modules/disputes/dispute.service.js'

const app = express()
app.use(express.json())
app.use('/api/disputes', router)

const UUID = '11111111-1111-4111-8111-111111111111'
const valid = { contractId: UUID, milestoneId: UUID, reason: 'WORK_INCOMPLETE', description: 'Mobile layout is broken everywhere.' }
const as = (r, user) => r.set('x-user', user)

beforeEach(() => vi.clearAllMocks())

describe('POST /api/disputes', () => {
    test('valid body -> 201 and the service gets the user id + body', async () => {
        const res = await as(request(app).post('/api/disputes'), 'client').send(valid)
        expect(res.status).toBe(201)
        expect(svc.createDispute).toHaveBeenCalledWith('client', valid)
    })
    test('GHOST_DETECTED cannot be chosen by a user', async () => {
        const res = await as(request(app).post('/api/disputes'), 'client').send({ ...valid, reason: 'GHOST_DETECTED' })
        expect(res.status).toBe(400)
        expect(res.body.error).toMatch(/^reason:/)
        expect(svc.createDispute).not.toHaveBeenCalled()
    })
    test('description over 2000 chars is rejected', async () => {
        const res = await as(request(app).post('/api/disputes'), 'client').send({ ...valid, description: 'x'.repeat(2001) })
        expect(res.status).toBe(400)
        expect(res.body.error).toMatch(/^description:/)
    })
    test('unknown fields are stripped', async () => {
        await as(request(app).post('/api/disputes'), 'client').send({ ...valid, status: 'RESOLVED_CLIENT', raisedById: 'someone-else' })
        expect(svc.createDispute).toHaveBeenCalledWith('client', valid)
    })
    test('no token -> 401', async () => {
        expect((await request(app).post('/api/disputes').send(valid)).status).toBe(401)
    })
})

describe('POST /api/disputes/:id/evidence', () => {
    test('valid evidence with https link -> 201', async () => {
        const body = { content: 'Screenshot of the broken layout.', url: 'https://example.com/shot' }
        const res = await as(request(app).post('/api/disputes/d1/evidence'), 'free').send(body)
        expect(res.status).toBe(201)
        expect(svc.addEvidence).toHaveBeenCalledWith('free', 'd1', body)
    })
    test('link is optional', async () => {
        expect((await as(request(app).post('/api/disputes/d1/evidence'), 'free').send({ content: 'No link, just words here.' })).status).toBe(201)
    })
    test.each(['http://example.com', 'javascript:alert(1)', 'https://u:p@example.com'])('rejects url %s', async (url) => {
        const res = await as(request(app).post('/api/disputes/d1/evidence'), 'free').send({ content: 'Some evidence text.', url })
        expect(res.status).toBe(400)
        expect(res.body.error).toMatch(/^url:/)
    })
    test('too-short content is rejected', async () => {
        const res = await as(request(app).post('/api/disputes/d1/evidence'), 'free').send({ content: 'short' })
        expect(res.status).toBe(400)
        expect(res.body.error).toMatch(/^content:/)
    })
})

describe('POST /api/disputes/:id/appeal', () => {
    test('valid statement -> 200', async () => {
        const res = await as(request(app).post('/api/disputes/d1/appeal'), 'free').send({ statement: 'The proposal ignored my evidence.' })
        expect(res.status).toBe(200)
        expect(svc.appealProposal).toHaveBeenCalledWith('free', 'd1', { statement: 'The proposal ignored my evidence.' })
    })
    test('short statement -> 400', async () => {
        const res = await as(request(app).post('/api/disputes/d1/appeal'), 'free').send({ statement: 'no' })
        expect(res.status).toBe(400)
        expect(res.body.error).toMatch(/^statement:/)
    })
})

describe('admin routes', () => {
    test('GET /admin/queue as a non-admin -> 403 and never reaches the service', async () => {
        const res = await as(request(app).get('/api/disputes/admin/queue'), 'client')
        expect(res.status).toBe(403)
        expect(res.body).toEqual({ error: 'Admin only' })
        expect(svc.getAdminQueue).not.toHaveBeenCalled()
    })
    test('GET /admin/queue as admin -> the queue, NOT swallowed by /:id', async () => {
        const res = await as(request(app).get('/api/disputes/admin/queue'), 'admin')
        expect(res.status).toBe(200)
        expect(res.body).toEqual([{ id: 'q1' }])
        expect(svc.getAdminQueue).toHaveBeenCalled()
        expect(svc.getDispute).not.toHaveBeenCalled()
    })
    test('PATCH /:id/resolve as a non-admin (e.g. the client) -> 403, service untouched', async () => {
        const res = await as(request(app).patch('/api/disputes/d1/resolve'), 'client')
            .send({ resolution: 'RESOLVED_CLIENT', notes: 'I want my money back.' })
        expect(res.status).toBe(403)
        expect(svc.resolveDispute).not.toHaveBeenCalled()
    })
    test('PATCH /:id/resolve as admin -> 200', async () => {
        const body = { resolution: 'RESOLVED_CLIENT', notes: 'Work was never delivered.' }
        const res = await as(request(app).patch('/api/disputes/d1/resolve'), 'admin').send(body)
        expect(res.status).toBe(200)
        expect(svc.resolveDispute).toHaveBeenCalledWith('d1', 'admin', body)
    })
    test('PATCH /:id/resolve with a bad resolution -> 400', async () => {
        const res = await as(request(app).patch('/api/disputes/d1/resolve'), 'admin').send({ resolution: 'MAYBE', notes: 'whatever it is' })
        expect(res.status).toBe(400)
        expect(res.body.error).toMatch(/^resolution:/)
    })
    test('PATCH /:id/resolve with short notes -> 400', async () => {
        const res = await as(request(app).patch('/api/disputes/d1/resolve'), 'admin').send({ resolution: 'RESOLVED_CLIENT', notes: 'short' })
        expect(res.status).toBe(400)
        expect(res.body.error).toMatch(/^notes:/)
    })
})

describe('errors from the service', () => {
    test('become 400 with the message', async () => {
        svc.getDispute.mockRejectedValueOnce(new Error('Unauthorized'))
        const res = await as(request(app).get('/api/disputes/d1'), 'out')
        expect(res.status).toBe(400)
        expect(res.body).toEqual({ error: 'Unauthorized' })
    })
})