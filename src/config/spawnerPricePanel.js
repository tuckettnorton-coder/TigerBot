// A price update can also be the active close-request panel. Keep its quote
// intact when cancelled or replaced by a manual close request; a new price
// update deletes the older quote.
export const SPAWNER_PRICE_UPDATE_TITLE = 'Spawner Prices Updated';

export function isSpawnerPriceUpdatePanel(message) {
  return message?.embeds?.some(embed => embed.title === SPAWNER_PRICE_UPDATE_TITLE &&
    (!embed.footer?.text || embed.footer.text === 'Tiger Market • Spawner Price Update')) || false;
}
