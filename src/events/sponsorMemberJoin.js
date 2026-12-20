import { Events } from 'discord.js';
import { sponsorService } from '../services/sponsorService.js';

export default {
  name: Events.GuildMemberAdd,
  once: false,
  async execute(member) {
    await sponsorService.onMemberJoin(member);
  },
};
