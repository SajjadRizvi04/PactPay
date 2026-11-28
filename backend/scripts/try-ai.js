import { requestProposal } from '../src/modules/disputes/dispute.ai.js'
import { parseProposal } from '../src/modules/disputes/dispute.rules.js'

const text = await requestProposal(
    'Respond with JSON only: {"ruling":"UNSURE","confidence":0.1,"reasoning":"Connectivity test."}'
)
console.log('raw:', text)
console.log('parsed:', parseProposal(text))
process.exit(0)