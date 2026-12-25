import test from 'node:test';
import assert from 'node:assert/strict';
import { Collection, PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import { hasGuildBypass } from '../src/utils/guildAccess.js';
import messageCreate from '../src/events/messageCreate.js';
import { enforceNoEditOnUpdate } from '../src/services/noEditService.js';
import { authorized, ACCESS_ROLE } from '../src/services/serverBackupService.js';
import { ModerationService } from '../src/services/moderation/moderationService.js';
import { hasBoosterRole } from '../src/services/boostSchematicService.js';

function context(id) {
  const guild = { id: 'guild', ownerId: 'owner' };
  const member = { guild, id, roles: { cache: new Collection() },
    permissions: new PermissionsBitField(id === 'admin' ? PermissionFlagsBits.Administrator : PermissionFlagsBits.ManageGuild) };
  guild.members = { cache: new Map([[id, member]]), fetch: async () => member };
  return { guild, user: { id }, member };
}

for (const id of ['owner', 'admin', 'regular']) {
  const privileged = id !== 'regular';
  test(id + ' command and backup access', async () => {
    const i = context(id);
    assert.equal(hasGuildBypass(i, 'ban'), privileged);
    assert.equal(await hasBoosterRole(i), privileged);
    if (privileged) await ModerationService.assertModerationCommandAccess(i.member);
    else await assert.rejects(ModerationService.assertModerationCommandAccess(i.member));
    assert.equal(hasGuildBypass(i, 'server'), false);
    assert.equal(await authorized(i), id === 'owner');
    i.member.roles.cache.set(ACCESS_ROLE, { id: ACCESS_ROLE });
    assert.equal(await authorized(i), true);
  });

  test(id + ' new messages, invalid counts and link edits', async () => {
    const { guild, user, member } = context(id);
    for (const channelId of ['1560862556778930316','1504946935197597878','1585495645014196324','count']) {
      let deleted = 0, warned = 0;
      const client = { db: { get: async key => key.startsWith('countingGame:') ?
        { enabled: true, channelId: 'count' } : key.endsWith(':noedit') ? { enabled: true } : null } };
      const message = { guild, author: user, member, channelId, client, id: id + channelId,
        attachments: new Map(), content: 'giveaway https://example.com',
        channel: { id: channelId, send: async () => { warned++; return { delete: async () => {} }; } },
        delete: async () => { deleted++; } };
      await messageCreate.execute(message, client);
      assert.equal(deleted, privileged ? 0 : 1, channelId);
      if (privileged) assert.equal(warned, 0);
      assert.equal(await enforceNoEditOnUpdate({ content: 'old' }, message), !privileged);
    }
  });
}
