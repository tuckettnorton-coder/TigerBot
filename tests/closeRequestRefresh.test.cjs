const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const dbData = new Map();
const db = { initialized:true, async get(k, fallback) { return dbData.get(k) ?? fallback; }, async set(k,v){dbData.set(k,v);return true;}, async delete(k){dbData.delete(k)}, async list(p){return [...dbData.keys()].filter(k=>k.startsWith(p))}};
class Embed { setTitle(v){this.title=v;return this;} setDescription(v){this.description=v;return this;} addFields(v){this.fields=v;return this;} setFooter(v){this.footer=v;return this;} }
class Button { setCustomId(v){this.customId=v;return this;} setLabel(v){this.label=v;return this;} setStyle(v){this.style=v;return this;} setEmoji(v){this.emoji=v;return this;} }
class Row { addComponents(...v){this.components=v;return this;} }
class Slash { setName(){return this;} setDescription(){return this;} setDMPermission(){return this;} }
const config={
 support:{label:'Support',categoryName:'Support',pingRoles:[],accessRoles:[]},
 buying_selling_spawners:{label:'Buying/Selling Spawners',categoryName:'Buyer/Sellar',pingRoles:[],accessRoles:[]},
 building_services:{label:'Building services',categoryName:'Building/Diging',pingRoles:[],accessRoles:[]},
 digging_services:{label:'Digging services',categoryName:'Building/Diging',pingRoles:[],accessRoles:[]},
};
const mocks={'discord.js':{EmbedBuilder:Embed,ButtonBuilder:Button,ActionRowBuilder:Row,ButtonStyle:{Danger:4,Secondary:2,Primary:1},ChannelType:{GuildText:0,GuildCategory:4},PermissionFlagsBits:{Administrator:8,ViewChannel:1024},OverwriteType:{Role:0,Member:1},ModalBuilder:class{},TextInputBuilder:class{},TextInputStyle:{},SlashCommandBuilder:Slash},'src/config/ticketTypes.js':{TICKET_TYPES:config},'src/services/tickets/ticketLifecycleLogger.js':{ticketLifecycleLogger:{async created(){}},TICKET_LIFECYCLE_REASON_PREFIX:''},'src/services/transcriptArchive.js':{createTranscriptToken(){},TranscriptArchive:class{}},'src/utils/database.js':{db},'src/services/sponsorService.js':{parseSponsorAmount(){throw Error('Unexpected sponsor input')},SponsorInputError:class extends Error{}}};
mocks['src/services/regularGiveawayClaims.js'] = { regularClaimPanel() { throw Error('Unexpected giveaway claim'); } };
const modules=new Map();
function getModule(id) {
 if(modules.has(id)) return modules.get(id);
 let m;
 if(mocks[id]) { const x=mocks[id]; m=new vm.SyntheticModule(Object.keys(x),function(){for(const [k,v] of Object.entries(x))this.setExport(k,v);},{identifier:id}); }
 else m=new vm.SourceTextModule(fs.readFileSync(path.join(root,id),'utf8'),{identifier:id});
 modules.set(id,m);return m;
}
async function init(id){const m=getModule(id);if(m.status==='unlinked')await m.link((specifier,ref)=>getModule(specifier.startsWith('.')?path.posix.normalize(path.posix.join(path.posix.dirname(ref.identifier),specifier)):specifier));if(m.status==='linked')await m.evaluate();return m.namespace;}
class Collection extends Map{last(){return [...this.values()].at(-1)}find(fn){return [...this.values()].find(fn)}some(fn){return [...this.values()].some(fn)}}
const owner='123456789012345678', bot='999999999999999999';
function ticket(){
 let seq=0; const msgs=new Collection(); const guild={members:{cache:new Map([[owner,{}]])},roles:{cache:new Collection()}};
 const ch={id:'ticket',client:{user:{id:bot}},name:'support-0001',parent:{name:'Support'},type:0,topic:'Ticket owner: '+owner,guild,
 permissionOverwrites:{cache:new Collection([[owner,{type:1,id:owner,allow:{has:()=>true}}]])},messages:{async fetch(o){
 if(o.message){const m=msgs.get(o.message);if(!m)throw Object.assign(Error('Not found'),{code:10008});return m;}
 return new Collection([...msgs].reverse().filter(([id])=>!o.before||Number(id)<Number(o.before)).slice(0,o.limit));
 }}, async send(payload){if(ch.failSend)throw Error('send failed');return make(payload,bot);}};
 function make(payload,author){ const id=String(++seq); const m={id,author:{id:author},...payload,async delete(){msgs.delete(id);},async edit(data){Object.assign(m,data)}};msgs.set(id,m);return m;}
 return {ch,msgs,make};
}
function interaction(ch,member,message){return {channel:ch,member,message,user:{id:member.id},async deferReply(){this.deferred=true;},async editReply(v){this.answer=v;},async reply(v){this.answer=v;},async deleteReply(){this.answer=null;}}}
(async()=>{
 const service=await init('src/services/ticketService.js'); const store=await init('src/services/transcriptStore.js');
 const cmd=(await init('src/commands/Tickets/closerequest.js')).default;
 const buttons=(await init('src/interactions/buttons/ticket_buttons.js')).default;
 const button=buttons.find(x=>x.name==='ticket_close'), cancel=buttons.find(x=>x.name==='ticket_close_cancel'),confirm=buttons.find(x=>x.name==='ticket_close_confirm');
 const {ch,msgs,make}=ticket();const member={id:'staff',displayName:'Staff',guild:ch.guild,permissions:{has:()=>true}};
 const initial=await service.requestClose(ch,member);
 assert.equal((await store.getCloseRequest(ch.id)).messageId,initial.id);
 assert.equal(initial.content,'<@'+owner+'>');
 const normal=make({content:'normal ticket message'},owner);
 const run=interaction(ch,member);await cmd.execute(run);
 assert.match(run.answer,/Close request sent/);
 let active=await store.getCloseRequest(ch.id);assert(!msgs.has(initial.id));assert(msgs.has(normal.id));assert.equal(msgs.last().id,active.messageId);
 const previous=active.messageId;await button.execute(interaction(ch,member));
 active=await store.getCloseRequest(ch.id); assert(!msgs.has(previous));assert.equal(msgs.last().id,active.messageId);assert(active.expiresAt>Date.now()+86390000);
 const stale=interaction(ch,member,{id:previous});await cancel.execute(stale);assert.match(stale.answer,/no longer active/);
 const staleConfirm=interaction(ch,member,{id:previous});await confirm.execute(staleConfirm);assert.match(staleConfirm.answer,/no longer active/);
 // Simulate a legacy saved timer with no panel ID and more than 100 newer messages.
 await store.saveCloseRequest(ch.id,Date.now()-1000);
 const legacy=active.messageId;for(let i=0;i<120;i++)make({content:'conversation'},owner);
 const unrelated=make({embeds:[{title:'Close Request'}],components:[{components:[{customId:'ticket_close_confirm'}]}]},owner);
 const refresh=service.requestClose(ch,member);let fetched=false;const timer=service.processCloseRequestTimers({channels:{async fetch(){fetched=true;throw Error('stale timer should not close')}}});
 await Promise.all([refresh,timer]);assert(!fetched);assert(!msgs.has(legacy));assert(msgs.has(unrelated.id));
 // Simultaneous command/button clicks must still leave only one active panel.
 await Promise.all([cmd.execute(interaction(ch,member)),button.execute(interaction(ch,member)),button.execute(interaction(ch,member))]);
 const panels=[...msgs.values()].filter(m=>m.author.id===bot&&m.embeds?.[0]?.title==='Close Request');
 assert.equal(panels.length,1);assert.equal(msgs.last().id,panels[0].id);
 active=await store.getCloseRequest(ch.id); assert.equal(active.messageId,panels[0].id);
 const cancelCurrent=interaction(ch,member,panels[0]);await cancel.execute(cancelCurrent);assert.equal(await store.getCloseRequest(ch.id),null);assert.equal(panels[0].content,'Close request cancelled.');
 const next=await service.requestClose(ch,member);ch.failSend=true;
 await assert.rejects(service.requestClose(ch,member),/send failed/);assert.equal(await store.getCloseRequest(ch.id),null);assert(!msgs.has(next.id));
 // An affected spawner price update must itself become the active close request.
 const priceTicket=ticket();
 const priceChannel=priceTicket.ch;
 priceChannel.id='spawner-ticket';
 priceChannel.name='renamed-price-ticket';
 priceChannel.parent.name='Buyer/Sellar';
 priceChannel.topic=`Ticket owner: ${owner} | This is the start of the #skeleton-100-buy-1234 private channel. | Ticket service: buying_selling_spawners`;
 const priceStaff={...member,guild:priceChannel.guild};
 const priceOwner={id:owner,guild:priceChannel.guild};
 const quote={title:'Spawner Prices Updated',description:'Total: 1B'};
 const priorManualRun=interaction(priceChannel,priceStaff);
 await cmd.execute(priorManualRun);
 assert.match(priorManualRun.answer,/Close request sent/);
 const priorManual=priceTicket.msgs.last();
 const priorManualState=await store.getCloseRequest(priceChannel.id);
 assert.equal(priorManualState.source,'manual');
 assert.equal((await store.listCloseRequests()).find(r=>r.ticketId===priceChannel.id).source,'manual');
 assert.equal(await service.requestSpawnerPriceClose(priceChannel,quote),null);
 assert.deepEqual(await store.getCloseRequest(priceChannel.id),priorManualState);
 assert(priceTicket.msgs.has(priorManual.id));
 assert.equal(priceTicket.msgs.size,1);
 // Older saved close requests without a source marker are protected using
 // the actual bot-authored panel, and their existing timer stays untouched.
 await store.saveCloseRequest(priceChannel.id,priorManualState.expiresAt,priorManual.id);
 const legacyManualState=await store.getCloseRequest(priceChannel.id);
 assert.equal(legacyManualState.source,undefined);
 assert.equal(await service.requestSpawnerPriceClose(priceChannel,quote),null);
 assert.deepEqual(await store.getCloseRequest(priceChannel.id),legacyManualState);
 await cancel.execute(interaction(priceChannel,priceOwner,priorManual));
 assert.equal(await store.getCloseRequest(priceChannel.id),null);
 const combined=await service.requestSpawnerPriceClose(priceChannel,quote);
 assert(priceTicket.msgs.has(priorManual.id));
 assert.equal(priceTicket.msgs.size,2);
 assert.deepEqual(combined.embeds,[quote]);
 assert.equal(combined.content,'<@'+owner+'>');
 assert.deepEqual(combined.components[0].components.map(b=>b.customId),['ticket_close_confirm','ticket_close_cancel']);
 let priceActive=await store.getCloseRequest(priceChannel.id);
 assert.equal(priceActive.messageId,combined.id);
 assert.equal(priceActive.source,'spawner_price_update');
 assert(priceActive.expiresAt>Date.now()+86390000);
 // A legacy automatic update is still identifiable and may be refreshed.
 await store.saveCloseRequest(priceChannel.id,priceActive.expiresAt,combined.id);
 assert.equal(service.getTicketFromChannel(priceChannel).code,'1234');
 const revisedQuote={title:'Spawner Prices Updated',description:'Total: 1.1B'};
 const historical=priceTicket.make({embeds:[{title:'Spawner Prices Updated',footer:{text:'Tiger Market • Spawner Price Update'}}],components:[]},bot);
 const originalPanel=priceTicket.make({embeds:[{title:'Buying/Selling Spawners'}]},bot);
 const unrelatedQuote=priceTicket.make({embeds:[{title:'Spawner Prices Updated'}]},owner);
 let recentMessage;
 for(let i=0;i<120;i++)recentMessage=priceTicket.make({content:'conversation'},owner);
 const revised=await service.requestSpawnerPriceClose(priceChannel,revisedQuote);
 assert(!priceTicket.msgs.has(combined.id));assert(!priceTicket.msgs.has(historical.id));
 assert(priceTicket.msgs.has(originalPanel.id));assert(priceTicket.msgs.has(unrelatedQuote.id));assert(priceTicket.msgs.has(recentMessage.id));
 assert.equal(priceTicket.msgs.last().id,revised.id);
 assert.equal([...priceTicket.msgs.values()].filter(m=>m.author.id===bot&&m.embeds?.[0]?.title==='Spawner Prices Updated').length,1);
 assert.equal((await store.getCloseRequest(priceChannel.id)).messageId,revised.id);
 const stalePrice=interaction(priceChannel,priceOwner,combined);await confirm.execute(stalePrice);assert.match(stalePrice.answer,/no longer active/);
 const cancelled=interaction(priceChannel,priceOwner,revised);await cancel.execute(cancelled);
 assert.equal(await store.getCloseRequest(priceChannel.id),null);
 assert.equal(revised.embeds[0].description,'Total: 1.1B');assert.equal(revised.components.length,0);
 const again=await service.requestSpawnerPriceClose(priceChannel,revisedQuote);
 assert(!priceTicket.msgs.has(revised.id)); // Also delete a cancelled price quote.
 const manual=await service.requestClose(priceChannel,priceStaff);
 assert(priceTicket.msgs.has(again.id));assert.equal(again.components.length,0);
 assert.equal((await store.getCloseRequest(priceChannel.id)).messageId,manual.id);
 const manualState=await store.getCloseRequest(priceChannel.id);
 assert.equal(await service.requestSpawnerPriceClose(priceChannel,quote),null);
 assert(priceTicket.msgs.has(again.id));assert(priceTicket.msgs.has(manual.id));
 assert.deepEqual(await store.getCloseRequest(priceChannel.id),manualState);
 await cancel.execute(interaction(priceChannel,priceOwner,manual));
 const fresh=await service.requestSpawnerPriceClose(priceChannel,quote);
 assert(!priceTicket.msgs.has(again.id));assert(priceTicket.msgs.has(manual.id));
 assert.equal(priceTicket.msgs.last().id,fresh.id);
 assert.equal((await store.getCloseRequest(priceChannel.id)).messageId,fresh.id);
 priceChannel.failSend=true;
 await assert.rejects(service.requestSpawnerPriceClose(priceChannel,revisedQuote),/send failed/);
 assert(!priceTicket.msgs.has(fresh.id));assert.equal(await store.getCloseRequest(priceChannel.id),null);
 priceChannel.failSend=false;
 // Concurrent manual requests win before the automatic update can modify them.
 const pendingManual=service.requestClose(priceChannel,priceStaff);
 const pendingPrice=service.requestSpawnerPriceClose(priceChannel,quote);
 const [lockedManual,skippedPrice]=await Promise.all([pendingManual,pendingPrice]);
 assert.equal(skippedPrice,null);
 assert.equal((await store.getCloseRequest(priceChannel.id)).messageId,lockedManual.id);
 // A deleted manual panel still has a pending manual deadline; do not revive it.
 await lockedManual.delete();
 assert.equal(await service.requestSpawnerPriceClose(priceChannel,quote),null);
 assert.equal((await store.getCloseRequest(priceChannel.id)).messageId,lockedManual.id);
 await store.clearCloseRequest(priceChannel.id);
 await assert.rejects(service.requestSpawnerPriceClose(ch,quote),/not a managed spawner/);
 // All ticket creation paths use the same per-service limit, including
 // simultaneous modal submissions and services in a shared category.
 const otherOwner='234567890123456789';
 const categories = new Collection([...new Set(Object.values(config).map(t=>t.categoryName))].map((name,i)=>[`category-${i}`,{id:`category-${i}`,name,type:4}]));
 let created=0;
 const guild={id:'limit-guild',roles:{cache:new Collection(),everyone:{id:'everyone'}},members:{cache:new Collection()},channels:{
   cache:categories,
   async fetch(id){return id ? this.cache.get(id) : this.cache;},
   async create(payload){
     const channel={...payload,id:`channel-${++created}`,parent:this.cache.get(payload.parent),parentId:payload.parent,guild,async send(){}};
     this.cache.set(channel.id,channel);
     return channel;
   }
 }};
 const user={id:owner,username:'user',tag:'user'};
 const create=(typeId,u=user,answers={})=>service.createTicketChannel({guild,user:u,typeId,answers});
 const batch=await Promise.all(Array.from({length:4},()=>create('building_services')));
 assert.equal(batch.filter(r=>r.channel).length,3);
 assert.equal(batch.filter(r=>r.existing).length,1);
 assert.match(batch[3].limitMessage,/3 open tickets/);
 assert.equal((await service.findOpenTicketsOfType(guild,owner,'building_services')).length,3);
 const digging=await Promise.all(Array.from({length:4},()=>create('digging_services')));
 assert.equal(digging.filter(r=>r.channel).length,3);
 assert.equal(digging.filter(r=>r.existing).length,1);
 assert.equal(batch[0].channel.parentId,digging[0].channel.parentId);
 const tradeTicket=(mob,trade='buy',member=user)=>create('buying_selling_spawners',member,{spawner_type:mob,buy_or_sell:trade,amount:'3'});
 const [first,duplicate]=await Promise.all([tradeTicket('skeleton'),tradeTicket('skeleton','sell')]);
 assert(first.channel);
 assert.equal(duplicate.existing,first.channel);
 assert(duplicate.limitMessage.includes(`<#${first.channel.id}>`));
 first.channel.name='renamed';
 assert.equal((await tradeTicket('skeleton')).existing,first.channel);
 assert((await tradeTicket('skeleton','sell',{...user,id:otherOwner})).channel);
 for(const mob of ['pig','cow','irongolem','creeper','blaze','zombifiedpiglin']) {
   assert((await tradeTicket(mob)).channel);
 }
 assert.equal((await service.findOpenTicketsOfType(guild,owner,'buying_selling_spawners')).length,7);
 assert.match((await tradeTicket('anothermob')).limitMessage,/7 open spawner tickets/);
 guild.channels.cache.delete(first.channel.id);
 assert((await tradeTicket('skeleton','sell')).channel);
 const support=await Promise.all(Array.from({length:4},()=>create('support')));
 assert.equal(support.filter(r=>r.channel).length,3);
 assert.equal(support.filter(r=>r.existing).length,1);
 const renamed=batch[0].channel;
 renamed.name='renamed-by-staff';renamed.permissionOverwrites={cache:new Collection([[otherOwner,{id:otherOwner,type:1,allow:{has:()=>true}}]])};
 assert.equal((await service.findOpenTicketsOfType(guild,owner,'building_services')).length,3);
 assert.equal((await service.findOpenTicketsOfType(guild,otherOwner,'building_services')).length,0);
 const otherUser={...user,id:otherOwner};
 assert((await create('building_services',otherUser)).channel);
 guild.channels.cache.delete(batch[1].channel.id);
 assert((await create('building_services')).channel);
 assert((await create('building_services')).existing);
 // Legacy pre-service-tag tickets still use their original channel name
 // and persisted owner instead of crediting the staff member added to it.
 const legacyTicket={...renamed,id:'legacy-ticket',name:'renamed-1234',topic:'This is the start of the #building-1234 private channel.'};
 guild.channels.cache.set(legacyTicket.id,legacyTicket);
 await store.bindTicketOwner(legacyTicket.id,owner);
 assert.equal((await service.findOpenTicketsOfType(guild,owner,'building_services')).length,4);
 assert.equal((await service.findOpenTicketsOfType(guild,otherOwner,'building_services')).length,1);
 assert((await create('building_services')).existing);
 guild.channels.fetch=async()=>{throw Error('fetch failed')};
 await assert.rejects(create('building_services'),/fetch failed/);
 console.log('PASS: seven unique spawner tickets across buys and sells, three per other service, fourth blocked, shared category isolation, separate owners, concurrent submissions, renamed/legacy tickets and reopened slots');
 console.log('PASS: manual/legacy close-request protection, concurrent close protection, integrated spawner price replacement, 24-hour timer, cancelled quotes, stale buttons and posting failure');
 console.log('PASS: slash/button refresh, new deadline, legacy panel lookup, concurrent refreshes, expired timer protection, stale buttons, cancellation and failed posting');
})().catch(e=>{console.error(e);process.exitCode=1;});

