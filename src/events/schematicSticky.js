import { Events } from 'discord.js';
import { refreshSchematicPanel } from '../services/schematicPanelService.js';

export default {
  name: Events.MessageCreate,
  async execute(message, client) {
    await refreshSchematicPanel(message, client);
  },
};
