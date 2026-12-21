import test from 'node:test';
import assert from 'node:assert/strict';
import { processReview, authorized } from '../src/commands/Community/modules/tigerApplications.js';

const staff = '1513634231480483991';
const builder = '1584402962455724052';

function fixture(type, roleIds = [staff, builder]) {
  const roles = new Map(roleIds.map(id => [id, { id, position: 1 }]));
  const assigned = [];
  const replies = [];
  const saved = [];
  const member = {
    roles: { add: async role => assigned.push(role.id) },
    user: { send: async () => {} },
  };
  const guild = {
    roles: { cache: roles },
    members: { fetch: async () => member, me: { permissions: { has: () => true }, roles: { highest: { position: 10 } } } },
  };
  const channel = {
    isTextBased: () => true,
    send: async () => ({ id: 'message' }),
  };
  const client = {
    guilds: { fetch: async () => guild },
    channels: { fetch: async () => channel },
    db: { set: async (key, data) => saved.push({ ...data }) },
  };
  const interaction = { user: { id: 'reviewer' }, reply: async response => replies.push(response.content) };
  const application = { id: 'application', userId: 'applicant', guildId: 'guild', type, status: 'pending', answers: [], pendingMessageIds: [] };
  return { client, interaction, application, assigned, replies, saved };
}

for (const [type, expectedRole] of [['builder', builder], ['staff', staff]]) {
  test(`Accepting a ${type} application assigns only its appropriate role`, async () => {
    const { client, interaction, application, assigned, saved } = fixture(type);
    await processReview(client, interaction, application, 'accept', 'Approved');
    assert.deepEqual(assigned, [expectedRole]);
    assert.equal(application.status, 'approved');
    assert.equal(saved.at(-1).status, 'approved');
  });
}

test('Builder applications remain pending if the new Builder/Digger role is missing', async () => {
  const { client, interaction, application, assigned, replies, saved } = fixture('builder', [staff]);
  await processReview(client, interaction, application, 'accept', 'Approved');
  assert.deepEqual(assigned, []);
  assert.equal(application.status, 'pending');
  assert.deepEqual(saved, []);
  assert.match(replies[0], /role was not found/);
});

test('Changing the acceptance role does not grant application-review authority to Builder/Digger role', async () => {
  const interaction = role => ({ memberPermissions: { has: () => false }, member: { roles: { cache: new Map([[role, {}]]) } } });
  assert.equal(await authorized(interaction(staff)), true);
  assert.equal(await authorized(interaction(builder)), false);
});
