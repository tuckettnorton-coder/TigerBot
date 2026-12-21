import { voiceModerationLogger } from './voiceModerationAudit.js';

export default {
  name: 'voiceStateUpdate',
  async execute(oldState, newState) {
    voiceModerationLogger.observe(oldState, newState);
  },
};
