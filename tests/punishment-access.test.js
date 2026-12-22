import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { canUsePunishmentCommand, hasModerationStaffRole } from '../src/utils/punishmentAccess.js';

const staff = '1513634231480483991';
function interaction(roles = [], kind = 'slash') {
  return {
    guild: { id: 'guild' },
    member: { user: { bot: false }, roles: { cache: roles } },
    _isPrefixCommand: kind === 'prefix',
    isChatInputCommand: () => kind === 'slash',
    isButton: () => kind === 'button',
    isUserSelectMenu: () => kind === 'select',
    isModalSubmit: () => kind === 'modal',
  };
}
test('staff explicitly allowed by Discord can issue and reverse punishments without native permissions', () => {
  const i = interaction([{ id: staff }]);
  assert.equal(hasModerationStaffRole(i.member), true);
  assert.equal(canUsePunishmentCommand(i, false), true);
  assert.equal(canUsePunishmentCommand(interaction([{ id: 'unrelated' }]), false), false);
  i.member.roles.cache = [];
  assert.equal(canUsePunishmentCommand(i, false), false);
  assert.equal(canUsePunishmentCommand(interaction([{ id: staff }], 'prefix'), false), false);
  assert.equal(canUsePunishmentCommand(interaction([], 'prefix'), true), true);
});
test('warning components accept current authorized staff without native permissions and reject nonstaff', () => {
  for (const kind of ['button', 'select', 'modal']) {
    const i = interaction([{ id: staff }], kind);
    assert.equal(canUsePunishmentCommand(i, false), false);
    assert.equal(canUsePunishmentCommand(i, false, { allowComponents: true }), true);
    i.member.roles.cache = [];
    assert.equal(canUsePunishmentCommand(i, false, { allowComponents: true }), false);
  }
});
test('existing punishment authorization, weekly limits, hierarchy and Discord command ACLs stay in place', async () => {
  const read = name => readFile(new URL('../src/commands/Moderation/' + name + '.js', import.meta.url), 'utf8');
  for (const name of ['ban', 'kick', 'timeout']) assert.match(await read(name), /assertModerationCommandAccess/);
  for (const name of ['ban', 'kick']) assert.match(await read(name), /assertWeeklyLimit/);
  for (const name of ['warn', 'warnings', 'unban', 'untimeout']) {
    const source = await read(name);
    assert.match(source, /useDiscordCommandPermissions: true/);
    assert.match(source, /assertDelegatedPunishmentCommandAccess\(interaction, config, PermissionFlagsBits\./);
    assert.match(source, /setDefaultMemberPermissions\(/);
  }
  const panel = await read('warning-panel');
  assert.match(panel, /useDiscordCommandPermissions: true/);
  assert.match(panel, /canUseWarningPanel/);
  const handlers = await readFile(new URL('../src/handlers/warningHandlers.js', import.meta.url), 'utf8');
  assert.equal((handlers.match(/canUseWarningPanel\(interaction, client, originalModeratorId\)/g) || []).length, 4);
  const service = await readFile(new URL('../src/services/moderation/moderationService.js', import.meta.url), 'utf8');
  assert.match(service, /const botCheck = this.validateBotHierarchy/);
  assert.match(service, /const modCheck = this.validateHierarchy/);
});
