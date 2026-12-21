import test from 'node:test';
import assert from 'node:assert/strict';
import { data as regearUpdateCommand, formatShulkerServiceMessage } from '../src/commands/Utility/shulker-update.js';
import { TICKET_TYPES } from '../src/config/ticketTypes.js';
import { buildShulkerUploadModal, getNextShulkerUpload, getShulkerUploadOrder, primaryShulkerRow } from '../src/interactions/selectMenus/shulker_service.js';
import { startShulkerDraft, patchShulkerDraft, clearShulkerDraft, getTotalShulkerQuantity } from '../src/utils/shulkerDrafts.js';
import { buildShulkerAmountsModal, parseShulkerQuantity } from '../src/interactions/modals/shulker_service_quantity.js';

test('Regear Service uses the new fixed per-box pricing tiers and refund policy by default', () => {
  const message = formatShulkerServiceMessage({ serviceFeePercent: 30, refundFeePercent: 10 });
  assert.ok(message.includes('**27–54 Regear Boxes:** 6M per regear box.'));
  assert.ok(message.includes('**81+ Regear Boxes:** 3M per regear box.'));
  assert.ok(message.includes('Orders must be in multiples of 27'));
  assert.ok(message.includes('do not include the cost of materials'));
  assert.ok(message.includes('a **10% fee** will be deducted'));
  assert.ok(message.includes('within 48 hours'));
  assert.ok(message.includes('NO refunds will be issued'));
  assert.ok(message.includes('WE NEVER GO FIRST'));
  assert.ok(!message.includes('add 30%'));
});

test('Regear Service update supports changing the two per-box prices and refund fee', () => {
  const message = formatShulkerServiceMessage({ smallOrderPriceM: 7, largeOrderPriceM: 4, refundFeePercent: 15 });
  assert.ok(message.includes('**27–54 Regear Boxes:** 7M per regear box.'));
  assert.ok(message.includes('**81+ Regear Boxes:** 4M per regear box.'));
  assert.ok(message.includes('a **15% fee** will be deducted'));
});

test('Regear Service keeps its dedicated ping in addition to the common ticket role', () => {
  const shulker = TICKET_TYPES.shulker_service;
  const support = TICKET_TYPES.support;
  const newRole = '1566201577403064360';
  assert.equal(shulker.categoryId, '1566191035934179439');
  assert.equal(shulker.categoryName, 'Regear Service');
  assert.ok(shulker.welcomeMessage.includes(`<@&${newRole}>`));
  assert.ok(shulker.pingRoles.includes(newRole));
  assert.ok(support.pingRoles.every(role => shulker.pingRoles.includes(role)));
  assert.deepEqual(support.pingRoles, ['1513634231480483991']);
  assert.ok(support.welcomeMessage.includes('||<@&1513634231480483991>||'));
  assert.deepEqual(support.accessRoles, ['1505252058591138004', '1536860897509900389']);
  assert.deepEqual(shulker.accessRoles, support.accessRoles);
  assert.ok(!support.pingRoles.includes(newRole));
  assert.ok(!support.welcomeMessage.includes(`<@&${newRole}>`));
});

test('Inventory-only and Hotbar-only tickets require exactly one matching upload field', () => {
  for (const first of ['inventory', 'hotbar']) {
    const draft = {
      sessionId: first,
      primary: first,
      includeInventory: first === 'inventory',
      includeHotbar: first === 'hotbar',
      screenshots: {},
    };
    assert.deepEqual(getShulkerUploadOrder(draft), [first]);
    assert.equal(getNextShulkerUpload(draft), first);
    const modal = buildShulkerUploadModal(draft).toJSON();
    assert.equal(modal.components.length, 2);
    assert.ok(JSON.stringify(modal.components.at(-1)).includes('"ign"'));
    assert.ok(JSON.stringify(modal).includes(`${first}_image`));
    const other = first === 'inventory' ? 'hotbar' : 'inventory';
    assert.ok(!JSON.stringify(modal).includes(`${other}_image`));
  }
});

test('Both views are uploaded one after the other, in the order selected', () => {
  for (const first of ['inventory', 'hotbar']) {
    const other = first === 'inventory' ? 'hotbar' : 'inventory';
    const draft = {
      sessionId: `both-${first}`,
      primary: first,
      includeInventory: true,
      includeHotbar: true,
      screenshots: {},
    };
    assert.deepEqual(getShulkerUploadOrder(draft), [first, other]);
    const firstModal = buildShulkerUploadModal(draft).toJSON();
    assert.equal(firstModal.components.length, 1);
    assert.ok(JSON.stringify(firstModal).includes(`${first}_image`));
    assert.ok(!JSON.stringify(firstModal).includes(`${other}_image`));

    draft.screenshots[first] = { name: 'first.png', url: 'https://example.com/first.png' };
    assert.equal(getNextShulkerUpload(draft), other);
    const nextModal = buildShulkerUploadModal(draft).toJSON();
    assert.equal(nextModal.components.length, 2);
    assert.ok(JSON.stringify(nextModal.components.at(-1)).includes('"ign"'));
    assert.ok(JSON.stringify(nextModal).includes(`${other}_image`));
    assert.ok(!JSON.stringify(nextModal).includes(`${first}_image`));

    draft.screenshots[other] = { name: 'second.png', url: 'https://example.com/second.png' };
    assert.equal(getNextShulkerUpload(draft), null);
  }
});

test('Shulker draft tracks separate selected quantities and screenshots', () => {
  const draft = startShulkerDraft('shulker-test-guild', 'shulker-test-user');
  patchShulkerDraft('shulker-test-guild', 'shulker-test-user', draft.sessionId, {
    primary: 'inventory',
    includeInventory: true,
    includeHotbar: false,
  });
  assert.equal(getNextShulkerUpload(draft), 'inventory');
  assert.equal(draft.inventoryAmount, null);
  assert.equal(draft.hotbarAmount, null);
  patchShulkerDraft('shulker-test-guild', 'shulker-test-user', draft.sessionId, {
    inventoryAmount: 27,
    amountsComplete: true,
  });
  assert.equal(draft.inventoryAmount, 27);
  assert.equal(draft.hotbarAmount, null);
  patchShulkerDraft('shulker-test-guild', 'shulker-test-user', draft.sessionId, {
    screenshots: { inventory: { url: 'https://example.com/inventory.png', name: 'inventory.png' } },
  });
  assert.equal(getNextShulkerUpload(draft), null);
  clearShulkerDraft('shulker-test-guild', 'shulker-test-user');
});

test('Regear tickets still show the two exclusive first-choice options', () => {
  const primary = primaryShulkerRow('test').toJSON();
  assert.equal(primary.components[0].options.length, 2);
});

test('Each selected shulker type requires its own positive multiple of 27', () => {
  for (const invalid of ['0', '1', '26', '1.5', '-27', '27.5', 'twenty seven', '12,34', '28', '53', '55', '80', '100', '1,000', '']) {
    assert.equal(parseShulkerQuantity(invalid), null);
  }
  assert.equal(parseShulkerQuantity('27'), 27);
  assert.equal(parseShulkerQuantity('54'), 54);
  assert.equal(parseShulkerQuantity('81'), 81);
  assert.equal(parseShulkerQuantity('108'), 108);
  assert.equal(parseShulkerQuantity('1,080'), 1080);
});

test('Quantity modal has one field when only Inventory or only Hotbar is selected', () => {
  for (const first of ['inventory', 'hotbar']) {
    const draft = {
      sessionId: `quantity-${first}`,
      primary: first,
      includeInventory: first === 'inventory',
      includeHotbar: first === 'hotbar',
    };
    const data = buildShulkerAmountsModal(draft).toJSON();
    assert.equal(data.components.length, 1);
    assert.ok(JSON.stringify(data).includes(`${first}_amount`));
    const other = first === 'inventory' ? 'hotbar' : 'inventory';
    assert.ok(!JSON.stringify(data).includes(`${other}_amount`));
  }
});

test('Quantity modal has separate multiples-of-27 Inventory and Hotbar fields when both are selected', () => {
  for (const primary of ['inventory', 'hotbar']) {
    const draft = { sessionId: 'quantity-both', primary, includeInventory: true, includeHotbar: true };
    const data = buildShulkerAmountsModal(draft).toJSON();
    assert.equal(data.components.length, 2);
    assert.ok(JSON.stringify(data).includes('inventory_amount'));
    assert.ok(JSON.stringify(data).includes('hotbar_amount'));
    const fields = data.components.map(row => row.components[0].custom_id);
    assert.deepEqual(fields, primary === 'inventory'
      ? ['inventory_amount', 'hotbar_amount']
      : ['hotbar_amount', 'inventory_amount']);
  }
});

test('Regear ticket fields show each selected amount and the combined total', () => {
  const fields = TICKET_TYPES.shulker_service.form;
  assert.equal(fields.some(field => field.id === 'shulker_count'), false);
  assert.ok(fields.some(field => field.id === 'inventory_amount'));
  assert.ok(fields.some(field => field.id === 'hotbar_amount'));
  assert.ok(fields.some(field => field.id === 'total_shulkers' && field.label === 'Total Regear Boxes'));
  assert.equal(fields.at(-1).id, 'ign');
});

test('Total shulkers combines selected amounts and rejects invalid amounts individually', () => {
  assert.equal(getTotalShulkerQuantity({ includeInventory: true, inventoryAmount: 27 }), 27);
  assert.equal(getTotalShulkerQuantity({ includeHotbar: true, hotbarAmount: 54, inventoryAmount: 99 }), 54);
  assert.equal(getTotalShulkerQuantity({ includeInventory: true, includeHotbar: true, inventoryAmount: 27, hotbarAmount: 54 }), 81);
  assert.equal(getTotalShulkerQuantity({ includeInventory: true, includeHotbar: true, inventoryAmount: 28, hotbarAmount: 53 }), null);
  assert.equal(getTotalShulkerQuantity({ includeInventory: true, includeHotbar: true, inventoryAmount: 27, hotbarAmount: 28 }), null);
  assert.equal(getTotalShulkerQuantity({ includeInventory: true, inventoryAmount: 0 }), null);
  assert.equal(getTotalShulkerQuantity({}), null);
});


test('Regear branding is used in the service post, ticket definition and update command', () => {
  const message = formatShulkerServiceMessage();
  assert.ok(message.startsWith('# Inv/Hotbar Regear Service'));
  assert.ok(message.includes('Create a `Regear Service` ticket'));
  assert.doesNotMatch(message, /shulker/i);
  assert.equal(TICKET_TYPES.shulker_service.label, 'Regear Service');
  assert.equal(regearUpdateCommand.name, 'regear-update');
});
