import { Events } from 'discord.js';
import { allowedRoleService } from '../services/allowedRoleService.js';

export default {
  name: Events.GuildMemberAdd,
  once: false,
  async execute(member) { await allowedRoleService.onMemberJoin(member); },
};
