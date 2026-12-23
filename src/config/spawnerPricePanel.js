// A price update can also be the active close-request panel. Keep its quote
// intact when the request is cancelled or replaced by a newer close request.
export const SPAWNER_PRICE_UPDATE_TITLE = 'Spawner Prices Updated';

export function isSpawnerPriceUpdatePanel(message) {
  return message?.embeds?.some(embed => embed.title === SPAWNER_PRICE_UPDATE_TITLE &&
    (!embed.footer?.text || embed.footer.text === 'Tiger Market • Spawner Price Update')) || false;
}
