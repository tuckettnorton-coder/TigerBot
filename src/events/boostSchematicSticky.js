import { Events } from 'discord.js';
import { refreshBoostPanel } from '../services/boostSchematicService.js';

export default {
  name: Events.MessageCreate,
  async execute(message, client) {
    await refreshBoostPanel(message, client);
  },
};
