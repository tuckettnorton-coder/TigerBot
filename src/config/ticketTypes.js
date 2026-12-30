export const BUILDER_TICKET_STAFF_ROLE_ID = '1584402962455724052';
export const MEDIA_MOD_TICKET_STAFF_ROLE_ID = '1585461267785846784';

// Staff ranks allowed in both spawner-trade and middleman tickets.
export const MARKET_TICKET_STAFF_ROLE_IDS = Object.freeze([
  '1584367528015306812', // Sr Mod
  '1529312315504197822', // Mod
  '1536862034283593738', // Jr Mod
  '1584367906718875748', // Sr Helper
  '1505252058591138004', // Helper
]);

export const STAFF_PING_ID = '1513634231480483991';
export const STAFF_TICKET_RANKS = Object.freeze(['1536860897509900389', ...MARKET_TICKET_STAFF_ROLE_IDS]);
export const BUILDER_TICKET_RANKS = Object.freeze([
  '1536861272610709534', '1517213500655796265', '1584368409397694555',
  '1536974351272775720', '1584368790723108946',
]);
const staffAccess = { pingOnlyRoles: [STAFF_PING_ID], accessRoles: STAFF_TICKET_RANKS };
const buildAccess = {
  pingRoles: [BUILDER_TICKET_STAFF_ROLE_ID],
  pingOnlyRoles: [BUILDER_TICKET_STAFF_ROLE_ID, STAFF_PING_ID],
  accessRoles: [...STAFF_TICKET_RANKS, ...BUILDER_TICKET_RANKS],
};

export const TICKET_TYPES = {

  bot_support: {
    label: 'Bot Support',
    emoji: '⚙️',
    description: 'Get help with a bot-related question or problem.',
    botOnly: true,
    categoryName: 'Bot Support',
    categoryId: '1579925423968624670',
    supportUsers: ['1379011455906484284'],
    welcomeMessage: '{user} Welcome a <@1379011455906484284> will get to you shortly.',
    form: [
      { id: 'issue', label: 'What bot issue do you need help with?', required: true, style: 'paragraph', placeholder: 'Describe the problem or question' },
      { id: 'bot_name', label: 'Bot name (optional)', required: false, placeholder: 'Name of the Discord bot' },
    ],
  },
  custom_bot: {
    label: 'Buy a Custom Bot',
    emoji: '🤖',
    description: 'Request a custom Discord bot.',
    botOnly: true,
    categoryName: 'Custom Bot',
    categoryId: '1579925298634293478',
    supportUsers: ['1379011455906484284'],
    welcomeMessage: '{user} Welcome a <@1379011455906484284> will get to you shortly.',
    form: [
      { id: 'features', label: 'What features do you want?', required: true, style: 'paragraph', placeholder: 'Describe the features you need' },
      { id: 'hosting', label: 'Do you need hosting?', required: true, placeholder: 'Yes / No / Not sure' },
      { id: 'notes', label: 'Anything else? (optional)', required: false, style: 'paragraph', placeholder: 'Bot name, deadline, or other details' },
    ],
  },
  buying_selling_spawners: {
    label: 'Buying/Selling Spawners', emoji: '💸', description: 'Click this to buy or sell spawners', categoryName: 'Buyer/Sellar', pingRoles: ['1513634231480483991'], pingOnlyRoles: ['1513634231480483991'], accessRoles: [...MARKET_TICKET_STAFF_ROLE_IDS, 'Buyer/Seller'], welcomeMessage: '{user} Welcome a ||<@&1513634231480483991>|| will get to you shortly.',
    form: [{ id:'ign',label:'IGN',required:true,placeholder:'IGN' },{ id:'buy_or_sell',label:'Buy or Sell',required:true,placeholder:'Selected from dropdown' },{ id:'amount',label:'Amount (Minimum 3 Spawners)',required:true,placeholder:'Selected from dropdown' },{ id:'spawner_type',label:'What type of spawner?',required:true,placeholder:'Selected from dropdown' }],
  },
  claim_giveaway: { label:'Claim Giveaway',emoji:'🎉',description:'Click this to claim Giveaway',categoryName:'Giveaway',pingRoles: ['1513634231480483991'], ...staffAccess,welcomeMessage: '{user} Welcome a ||<@&1513634231480483991>|| will get to you shortly.',form:[{id:'hosted_by',label:'Who hosted the giveaway?',required:true,placeholder:'Example: Tiger'},{id:'win_amount',label:'How much did you win?',required:true,placeholder:'Enter the amount you won'},{id:'win_ss',label:'Send a SS of the win in ticket',required:true,placeholder:'Yes/Ok'},{id:'ign',label:'IGN',required:true,placeholder:'IGN'}] },
  report_staff: { label:'Report Staff',emoji:'⚠️',description:'Click this to Report Staff',categoryName:'Staff report',pingRoles:['Admin','Head | Manager','1513634231480483991'],pingOnlyRoles:['1513634231480483991'],welcomeMessage:'{user} Welcome a @Head | Manager @Admin ||<@&1513634231480483991>|| will get to you shortly.',form:[{id:'which_staff',label:'What staff?',required:true,placeholder:'Enter your reason'},{id:'what_happened',label:'What happened',required:true,placeholder:'What happened'}] },
  support: { label:'Support',emoji:'🆘',description:'Click this for Support',categoryName:'General support',pingRoles: ['1513634231480483991'], ...staffAccess,welcomeMessage: '{user} Welcome a ||<@&1513634231480483991>|| will get to you shortly.',form:[{id:'support_topic',label:'What do you need support with?',required:true,placeholder:'Enter your reason'},{id:'extra',label:'Anything extra?',required:true,placeholder:''}] },
  shulker_service: {
    label: 'Regear Service',
    emoji: '📦',
    description: 'Order inventory/hotbar regear boxes',
    categoryName: 'Regear Service',
    categoryId: '1566191035934179439',
    pingRoles: ['1513634231480483991', '1566201577403064360'], ...staffAccess,
    welcomeMessage: '{user} Welcome a ||<@&1513634231480483991>|| <@&1566201577403064360> will get to you shortly.',
    form: [
      { id: 'inventory_amount', label: 'Inventory regear boxes (multiples of 27)', required: false },
      { id: 'hotbar_amount', label: 'Hotbar regear boxes (multiples of 27)', required: false },
      { id: 'total_shulkers', label: 'Total Regear Boxes', required: false },
      { id: 'primary_type', label: 'Inventory or Hotbar?', required: true },
      { id: 'include_inventory', label: 'Do you want Inventory?', required: true },
      { id: 'include_hotbar', label: 'Do you want Hotbar?', required: true },
      { id: 'ign', label: 'What is your Minecraft IGN?', required: true },
    ],
  },
  digging_services: { label:'Digging services',emoji:'⛏️',description:'Click this for Digging services',categoryName:'Building/Diging',...buildAccess,welcomeMessage:'{user} Welcome a ||<@&1584402962455724052>|| will get to you shortly.',form:[{id:'area_size',label:'What size of area? (width X length X height)',required:true,placeholder:'Enter here'},{id:'has_area',label:'Do you have a area?',required:true,placeholder:'Yes/No'},{id:'region',label:'Do you want a certain region?',required:true,placeholder:'West/East/Oceania/Asia/Europe/None'},{id:'good_chords',label:'Do you want good coords?',required:true,placeholder:'Yes/No'},{id:'ign',label:'IGN',required:true,placeholder:'IGN'}] },
  building_services: {
    label:'Building services',emoji:'🏠',description:'Click this for Building services',categoryName:'Building/Diging',...buildAccess,welcomeMessage:'{user} Welcome a ||<@&1584402962455724052>|| will get to you shortly.',
    form:[
      {id:'what_built',label:'What do you need built?',required:true,placeholder:'Farm, stash, or custom build'},
      {id:'is_farm',label:'Is this a farm?',required:true,placeholder:'Yes/No'},
      {id:'price_value',label:'Farm earnings per day',required:true,placeholder:'Only required for farms'},
      {id:'schematic',label:'Do you have a schematic?',required:true,placeholder:'Yes/No'},
      {id:'area_dug',label:'Do you have an area dug out?',required:true,placeholder:'Yes/No'},
      {id:'digging_requested',label:'Do you want us to dig it out?',required:true,placeholder:'Yes/No'},
      {id:'digging_area_size',label:'Digging area size',required:true,placeholder:'100 × 10 × 50 or 100 10 50'},
      {id:'good_coords',label:'Good coords',required:true,placeholder:'Yes/No'},
      {id:'region',label:'Digging region',required:true,placeholder:'West/East/Oceania/Asia/Europe/None'},
      {id:'ign',label:'IGN',required:true,placeholder:'IGN'},
    ],
  },
  middleman: {
    label:'Middleman service',emoji:'🏦',description:'Click this for Middleman service',categoryName:'Middleman',pingRoles: ['1513634231480483991'], pingOnlyRoles: ['1513634231480483991'], accessRoles: [...MARKET_TICKET_STAFF_ROLE_IDS],welcomeMessage: '{user} Welcome a ||<@&1513634231480483991>|| will get to you shortly.',
    form:[
      {id:'your_ign',label:'Your IGN',required:true,placeholder:'Your Minecraft username'},
      {id:'person_ign',label:"Person's IGN",required:true,placeholder:"Other person's Minecraft username"},
    ],
  },
  advertisement: {
    label:'Advertisement',emoji:'💰',description:'Click this for Paid Advertisement services',categoryName:'Advertisement',pingRoles: ['1513634231480483991'], ...staffAccess, accessRoles: [...STAFF_TICKET_RANKS, 'Mod'],welcomeMessage: '{user} Welcome a ||<@&1513634231480483991>|| will get to you shortly.',
    form:[],
  },
  clip_farm_request: {
    label: 'Clip Farm Request',
    emoji: '🎬',
    description: 'Request a clip farm and share your idea.',
    categoryName: 'Clip Farm Request',
    categoryId: '1585473967114948648',
    pingRoles: [MEDIA_MOD_TICKET_STAFF_ROLE_ID],
    ...staffAccess,
    welcomeMessage: `{user} Welcome a ||<@&${MEDIA_MOD_TICKET_STAFF_ROLE_ID}>|| will get to you shortly.`,
    form: [
      { id: 'idea', label: "What's your idea?", required: true, style: 'paragraph', placeholder: 'Describe your clip farm idea', maxLength: 1024 },
      { id: 'ign', label: "What's your IGN?", required: true, placeholder: 'Your Minecraft username', maxLength: 64 },
    ],
  },
  sponsor_giveaway: { label:'Sponsor a giveaway',emoji:'😽',description:'Sponsor a giveaway (minimum 25M)',categoryName:'Sponsor a giveaway',pingRoles: ['1513634231480483991'], ...staffAccess,welcomeMessage: '{user} Welcome a ||<@&1513634231480483991>|| will get to you shortly.',form:[{id:'sponsor_amount',label:'Sponsor amount (minimum 25M)',required:true,placeholder:'e.g. 25M, 50M, 1B'}] },
};
export const TICKET_BY_ID = TICKET_TYPES;

