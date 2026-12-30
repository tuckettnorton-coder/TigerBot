// Activity tracking is independent of delegation and ticket access.
export const STAFF_STATS_RANKS = Object.freeze([
  '1536860897509900389', '1505252058591138004', '1584367906718875748',
  '1536862034283593738', '1529312315504197822', '1584367528015306812',
  '1536862219407597660', '1526333765633441943', '1584367040930517205',
  '1578996714197753946', '1517215676631089294', '1579026577289912430',
]);

// Role audit logging also covers the original Staff Team role.
export const STAFF_ACTIVITY_ROLES = Object.freeze(['1513634231480483991', ...STAFF_STATS_RANKS]);
export const tracksStaff = member => STAFF_ACTIVITY_ROLES.some(id => member?.roles?.cache?.has(id));
