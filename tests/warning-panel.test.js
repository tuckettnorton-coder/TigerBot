import test from 'node:test';
import assert from 'node:assert/strict';
import { WarningService } from '../src/services/moderation/warningService.js';
import { buildWarningPanel } from '../src/utils/warningPanel.js';

const userId = '123456789012345678';
const moderatorId = '234567890123456789';

test('Warning panel summary shows active counts and requires /warn to issue new warnings', async t => {
  t.mock.method(WarningService, 'getGuildWarnings', async () => [{ userId }, { userId }]);
  const panel = await buildWarningPanel('guild', moderatorId);
  const embed = panel.embeds[0].toJSON();
  assert.match(embed.description, /Only \/warn/);
  assert.equal(embed.fields.find(field => field.name === 'Active warnings').value, '2');
  assert.equal(embed.fields.find(field => field.name === 'Members with warnings').value, '1');
  const ids = panel.components.flatMap(row => row.toJSON().components.map(c => c.custom_id));
  assert.ok(ids.includes('warning_panel_member:' + moderatorId));
  assert.ok(ids.includes('warning_panel_refresh:' + moderatorId));
  assert.ok(!ids.some(id => id.startsWith('warn:')));
});

test('Member warning panel shows individual warnings and existing clear controls', async t => {
  t.mock.method(WarningService, 'getWarnings', async () => [{
    userId, moderatorId, reason: 'Manual warning', timestamp: 1000,
  }]);
  const panel = await buildWarningPanel('guild', moderatorId, userId);
  assert.match(panel.embeds[0].toJSON().description, /Active warnings:\*\* 1/);
  const ids = panel.components.flatMap(row => row.toJSON().components.map(c => c.custom_id));
  assert.ok(ids.includes('warning_clear_all:' + userId + ':' + moderatorId));
  assert.ok(ids.includes('warning_delete_specific:' + userId + ':' + moderatorId));
});
