import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const directory = process.argv[2]
assert.ok(directory, 'Pass the directory from codex app-server generate-json-schema.')
const schema = async file => JSON.parse(await readFile(join(directory, file + '.json'), 'utf8'))
const fields = async (file, keys) => {
  const { properties } = await schema(file)
  for (const key of keys) assert.ok(Object.hasOwn(properties, key), file + ': ' + key)
}

await fields('v2/ThreadStartParams', ['cwd', 'approvalPolicy', 'sandbox', 'ephemeral'])
await fields('v2/ThreadResumeParams', ['threadId', 'cwd', 'approvalPolicy', 'sandbox', 'excludeTurns'])
await fields('v2/TurnStartParams', ['threadId', 'input'])
await fields('v2/TurnInterruptParams', ['threadId', 'turnId'])
await fields('CommandExecutionRequestApprovalParams', ['threadId', 'turnId', 'itemId', 'command', 'cwd', 'kind',
  'networkApprovalContext', 'proposedExecpolicyAmendment', 'proposedNetworkPolicyAmendments'])
await fields('FileChangeRequestApprovalParams', ['threadId', 'turnId', 'itemId', 'grantRoot'])
const approval = await schema('CommandExecutionRequestApprovalResponse')
assert.equal(approval.properties.decision.$ref, '#/definitions/CommandExecutionApprovalDecision')
const decisions = approval.definitions.CommandExecutionApprovalDecision.oneOf.flatMap(option => option.enum ?? [])
assert.ok(decisions.includes('accept') && decisions.includes('decline'))
console.log('PASS: Codex App Server 0.180.0 schema fields and once-only approval decisions')
