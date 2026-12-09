import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AuditLogEvent, ChannelType, PermissionFlagsBits } from 'discord.js';
import { logger } from '../utils/logger.js';

export const ACCESS_ROLE = '1476355316877758627';
export const SLOTS = { hourly: 3600000, sixhour: 21600000, daily: 86400000, weekly: 604800000 };
const ROOT = path.join(process.env.TIGERBOT_DATA_DIR || process.env.DATA_DIR || (process.env.TIGERBOT_STORAGE_FILE ? path.dirname(path.resolve(process.env.TIGERBOT_STORAGE_FILE)) : path.join(process.cwd(), 'data')), 'server-backups');
const TYPES = new Set([0,2,4,5,13,15,16]);
const busy = new Set();
const reason = 'TigerBot server recovery';
const file = (id, name) => path.join(ROOT, id, name + '.json');
async function read(id, name, fallback = null) {
  try { return JSON.parse(await fs.readFile(file(id,name),'utf8')); }
  catch(e) { if(e.code === 'ENOENT') return fallback; throw e; }
}
async function write(id,name,value) {
  const dest = file(id,name);
  await fs.mkdir(path.dirname(dest), { recursive:true, mode:0o700 });
  const temp = dest + '.' + randomUUID() + '.tmp';
  let handle;
  try {
    handle = await fs.open(temp,'wx',0o600);
    await handle.writeFile(JSON.stringify(value));
    await handle.sync();
    await handle.close(); handle = null;
    await fs.rename(temp,dest);
    const dir = await fs.open(path.dirname(dest),'r');
    try { await dir.sync(); } finally { await dir.close(); }
  } finally { await handle?.close(); await fs.unlink(temp).catch(()=>{}); }
}
async function exclusive(guild, fn) {
  if(busy.has(guild.id)) throw new Error('A backup or restore is already running.');
  busy.add(guild.id);
  try { return await fn(); } finally { busy.delete(guild.id); }
}
export async function authorized(interaction) {
  if(!interaction.guild || !interaction.user) return false;
  try {
    const m = await interaction.guild.members.fetch({user:interaction.user.id,force:true});
    return interaction.user.id===interaction.guild.ownerId || m.roles.cache.has(ACCESS_ROLE);
  } catch { return false; }
}
function assertSnapshot(s,id) {
  if(!s || s.version!==1 || s.guildId!==id || !Number.isFinite(s.at) ||
    !Array.isArray(s.roles) || !Array.isArray(s.channels) || !Array.isArray(s.members) ||
    !s.roles.some(r=>r.id===id) || !s.roles.some(r=>r.id===ACCESS_ROLE)) throw new Error('Invalid or incomplete backup.');
  return s;
}
export async function listSlots(guild) {
  const out={};
  for(const key of Object.keys(SLOTS)) {
    const s=await read(guild.id,key);
    out[key]=s ? assertSnapshot(s,guild.id) : null;
  }
  return out;
}
export async function getStatus(guild) { return await read(guild.id,'state',{}); }
async function fetchMembers(guild) {
  for(let attempt=0;attempt<5;attempt++){
    try { return await guild.members.fetch(); }
    catch(e){
      const match=String(e.message).match(/retry after ([\d.]+) seconds/i);
      if(!match || attempt===4) throw e;
      await new Promise(resolve=>setTimeout(resolve,Math.ceil(Number(match[1])*1000)+1000));
    }
  }
}
async function fetchAllBans(guild){
  const out=[]; let after;
  for(;;){
    const page=await guild.bans.fetch({limit:1000,...(after?{after}:{})});
    for(const ban of page.values()) out.push({id:ban.user.id,reason:ban.reason??null});
    if(page.size<1000) return out;
    const next=[...page.keys()].reduce((a,b)=>BigInt(a)>BigInt(b)?a:b);
    if(next===after) throw new Error('Ban pagination did not advance');
    after=next;
  }
}
async function capture(guild, emergency=false, memberList=null) {
  await guild.fetch();
  const [roles,channels,members,rules,bans]=await Promise.all([guild.roles.fetch(),guild.channels.fetch(),memberList?Promise.resolve(memberList):fetchMembers(guild),guild.autoModerationRules.fetch(),fetchAllBans(guild)]);
  if(!emergency && !roles.has(ACCESS_ROLE)) throw new Error('Recovery access role is missing; existing backups preserved.');
  if(members.size<guild.memberCount) throw new Error('Member fetch incomplete; existing backups preserved.');
  const settings={};
  for(const key of ['name','description','verificationLevel','defaultMessageNotifications','explicitContentFilter','afkTimeout','afkChannelId','systemChannelId','systemChannelFlags','rulesChannelId','publicUpdatesChannelId','preferredLocale']) {
    const v=guild[key];
    if(v!==undefined) settings[key]=key==='systemChannelFlags'?v.bitfield:v;
  }
  return {
    version:1,guildId:guild.id,at:Date.now(),settings,bans,
    roles:[...roles.values()].map(r=>({id:r.id,name:r.name,color:r.color,colors:r.colors?{primaryColor:r.colors.primaryColor,secondaryColor:r.colors.secondaryColor,tertiaryColor:r.colors.tertiaryColor}:undefined,hoist:r.hoist,mentionable:r.mentionable,permissions:r.permissions.bitfield.toString(),position:r.rawPosition,managed:r.managed,unicodeEmoji:r.unicodeEmoji})),
    channels:[...channels.values()].filter(c=>c&&TYPES.has(c.type)).map(c=>({
      id:c.id,name:c.name,type:c.type,parentId:c.parentId,position:c.rawPosition,topic:c.topic,nsfw:c.nsfw,rateLimitPerUser:c.rateLimitPerUser,bitrate:c.bitrate,userLimit:c.userLimit,rtcRegion:c.rtcRegion,videoQualityMode:c.videoQualityMode,defaultAutoArchiveDuration:c.defaultAutoArchiveDuration,defaultThreadRateLimitPerUser:c.defaultThreadRateLimitPerUser,defaultSortOrder:c.defaultSortOrder,defaultForumLayout:c.defaultForumLayout,availableTags:c.availableTags?.map(t=>({name:t.name,moderated:t.moderated,emoji:t.emoji})),defaultReactionEmoji:c.defaultReactionEmoji,
      overwrites:[...c.permissionOverwrites.cache.values()].map(o=>({id:o.id,type:o.type,allow:o.allow.bitfield.toString(),deny:o.deny.bitfield.toString()}))
    })),
    members:[...members.values()].map(m=>({id:m.id,timeoutUntil:m.communicationDisabledUntilTimestamp??null,roles:[...m.roles.cache.keys()].filter(id=>id!==guild.id)})),
    rules:[...rules.values()].map(r=>({id:r.id,name:r.name,eventType:r.eventType,triggerType:r.triggerType,triggerMetadata:r.triggerMetadata,actions:r.actions,enabled:r.enabled,exemptRoles:[...r.exemptRoles.keys()],exemptChannels:[...r.exemptChannels.keys()]}))
  };
}
function resolve(map,id) {
  const seen=new Set();
  while(map[id] && !seen.has(id)){seen.add(id);id=map[id];}
  return id;
}
async function aliases(guild) { return await read(guild.id,'aliases',{roles:{},channels:{},rules:{}}); }
async function recoverReturningMembers(guild){
  const pending=await read(guild.id,'returning-members',{});
  const a=await aliases(guild);
  for(const [id,p] of Object.entries(pending)){
    if(Date.now()-p.at>7*86400000){delete pending[id];continue;}
    const member=await guild.members.fetch({user:id,force:true}).catch(()=>null);
    if(!member) continue;
    const remaining=[];
    for(const old of p.roles){
      const role=guild.roles.cache.get(resolve(a.roles,old));
      if(!role||role.managed||!role.editable) {remaining.push(old);continue;}
      // Privileged roles require manual review after a member rejoins.
      if(role.id===ACCESS_ROLE||role.permissions.has(PermissionFlagsBits.Administrator)||role.permissions.has(PermissionFlagsBits.ManageRoles)||role.permissions.has(PermissionFlagsBits.ManageGuild)||role.permissions.has(PermissionFlagsBits.BanMembers)||role.permissions.has(PermissionFlagsBits.KickMembers)||role.permissions.has(PermissionFlagsBits.ModerateMembers)) continue;
      try{if(!member.roles.cache.has(role.id)) await member.roles.add(role.id,reason);}catch{remaining.push(old);}
    }
    if(remaining.length) p.roles=remaining;else delete pending[id];
  }
  await write(guild.id,'returning-members',pending);
}
async function recoverKicks(guild,s,members,counts,errors,unbanned){
  const me=await guild.members.fetchMe();
  if(!me.permissions.has(PermissionFlagsBits.ViewAuditLog)){errors.push('Kick recovery needs View Audit Log');}
  const kicked=new Set();let before;
  while(me.permissions.has(PermissionFlagsBits.ViewAuditLog)){
    const page=await guild.fetchAuditLogs({type:AuditLogEvent.MemberKick,limit:100,...(before?{before}:{})});
    for(const e of page.entries.values()) if(e.createdTimestamp>s.at&&e.targetId) kicked.add(e.targetId);
    const last=page.entries.last();
    if(!last||last.createdTimestamp<=s.at||page.entries.size<100) break;
    before=last.id;
  }
  const banned=new Set((await fetchAllBans(guild)).map(b=>b.id));
  const pending=await read(guild.id,'returning-members',{});
  const channels=guild.channels.cache.filter(c=>c.type===ChannelType.GuildText&&c.permissionsFor(me)?.has(PermissionFlagsBits.CreateInstantInvite)&&c.permissionsFor(guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel));
  const channel=channels.get(guild.systemChannelId)||channels.first();
  const candidates=new Map(s.members.map(m=>[m.id,m]));
  for(const id of unbanned) if(!candidates.has(id)) candidates.set(id,{id,roles:[]});
  for(const m of candidates.values()){
    if(members.has(m.id)||(!kicked.has(m.id)&&!unbanned.has(m.id))||banned.has(m.id)||pending[m.id]?.dmSentAt) continue;
    pending[m.id]={at:Date.now(),roles:m.roles,dmSentAt:null};
    await write(guild.id,'returning-members',pending);
    const wasBanned=unbanned.has(m.id);
    if(wasBanned) counts.unbanInvites++;else counts.kicks++;
    if(!channel){errors.push('No public invite channel with Create Invite permission for '+m.id);continue;}
    let invite;
    try{
      invite=await channel.createInvite({maxAge:86400,maxUses:1,unique:true,reason});
      const user=await guild.client.users.fetch(m.id);
      await user.send('You were removed from '+guild.name+' after a server backup. If you wish to return, use this recovery invite (expires in 24 hours): '+invite.url);
      pending[m.id].dmSentAt=Date.now();
      await write(guild.id,'returning-members',pending);
      if(wasBanned) counts.unbanDMs++;else counts.kickDMs++;
    }catch(e){if(invite) await invite.delete(reason).catch(()=>{});errors.push('Recovery invite DM '+m.id+': '+e.message);}
  }
}
async function rotate(guild) {
  return exclusive(guild,async()=>{
    if(await read(guild.id,'returning-members')) await recoverReturningMembers(guild);
    const state=await getStatus(guild);
    // One-time migration: start all four schedules from a fresh successful capture.
    if((await read(guild.id,'schedule-version',{})).version!==2 && !(await read(guild.id,'hourly'))){
      const fresh=await capture(guild);
      const previous=await listSlots(guild);
      await write(guild.id,'before-schedule-reset',{at:Date.now(),slots:previous});
      for(const k of Object.keys(SLOTS)) await write(guild.id,k,fresh);
      await write(guild.id,'schedule-version',{version:2});
      await write(guild.id,'state',{...state,paused:false,reason:null,acceptedAt:fresh.at,scheduleVersion:2});
      return;
    }
    if(state.paused && !['Recovery running or awaiting review.','At least three channels or roles disappeared since the last snapshot.'].includes(state.reason)) return;
    // Clear legacy recovery and deletion-count pauses. Normal channel/role changes do not stop scheduled backups.
    if(state.paused){await write(guild.id,'state',{paused:false,acceptedAt:Date.now()});state.paused=false;state.acceptedAt=Date.now();}
    const slots=await listSlots(guild);
    const now=Date.now();
    const due=Object.keys(SLOTS).filter(k=>!slots[k]||now-slots[k].at>=SLOTS[k]);
    if(!due.length) return;
    const s=await capture(guild);
    for(const k of due){
      await write(guild.id,k,s);
      logger.info('Server backup saved '+guild.id+' '+k+' at '+new Date(s.at).toISOString());
    }
  });
}
export async function processServerBackups(client) {
  if(!client.isReady()) return;
  for(const guild of client.guilds.cache.values()) {
    if(!guild.available||busy.has(guild.id)) continue;
    try {
      if(!guild.roles.cache.has(ACCESS_ROLE) && !(await read(guild.id,'hourly'))) continue;
      await rotate(guild);
    } catch(e) { logger.warn('Server backup failed for '+guild.id+': '+e.message); }
  }
}
export async function resumeBackups(guild) {
  await exclusive(guild,async()=>{await capture(guild);await write(guild.id,'state',{paused:false,acceptedAt:Date.now()});});
}
function channelOptions(c, map, roleMap, guild, members) {
  const overwrites=c.overwrites.flatMap(o=>{
    const id=o.type===0?resolve(roleMap,o.id):o.id;
    if(o.type===0&&!guild.roles.cache.has(id) || o.type===1&&!members.has(id)) return [];
    return [{id,type:o.type,allow:BigInt(o.allow),deny:BigInt(o.deny)}];
  });
  const out={name:c.name,permissionOverwrites:overwrites,reason};
  if(c.type!==ChannelType.GuildCategory) out.parent=c.parentId?resolve(map,c.parentId):null;
  for(const k of ['topic','nsfw','rateLimitPerUser','bitrate','userLimit','rtcRegion','videoQualityMode','defaultAutoArchiveDuration','defaultThreadRateLimitPerUser','defaultSortOrder','defaultForumLayout','availableTags','defaultReactionEmoji']) if(c[k]!==undefined) out[k]=c[k];
  return out;
}
export async function restoreServer(guild, snapshot, actorId) {
  return exclusive(guild,async()=>{
    const actor=await guild.members.fetch({user:actorId,force:true});
    if(actorId!==guild.ownerId && !actor.roles.cache.has(ACCESS_ROLE)) throw new Error('Access denied.');
    const s=assertSnapshot(snapshot,guild.id);
    const activeSlots=await listSlots(guild);
    if(!Object.values(activeSlots).some(slot=>slot?.at===s.at)) throw new Error('Selected snapshot has expired. Reopen the recovery panel.');
    const me=await guild.members.fetchMe();
    if(!me.permissions.has([PermissionFlagsBits.ManageRoles,PermissionFlagsBits.ManageChannels,PermissionFlagsBits.ManageGuild])) throw new Error('TigerBot needs Manage Roles, Manage Channels and Manage Server.');
    const members=await fetchMembers(guild);
    const before=await capture(guild,true,members);
    await write(guild.id,'state',{paused:true,reason:'Recovery in progress; inspect if interrupted.',at:Date.now()});
    await write(guild.id,'pre-restore',before);
    const a=await aliases(guild);
    const unbanned=new Set();
    const errors=[]; const counts={roles:0,channels:0,members:0,rules:0,removed:0,bans:0,timeouts:0,kicks:0,kickDMs:0,unbanInvites:0,unbanDMs:0};
    const attempt=async(label,fn)=>{try{return await fn();}catch(e){errors.push(label+': '+e.message);return null;}};
    const saveAliases=()=>write(guild.id,'aliases',a);
    let roles=await guild.roles.fetch();
    for(const r of [...s.roles].sort((x,y)=>x.position-y.position)) {
      if(r.id===guild.id||r.managed) continue;
      let id=resolve(a.roles,r.id);
      if(!roles.has(id)) {
        const created=await attempt('Create role '+r.name,()=>guild.roles.create({name:r.name,permissions:0n,reason}));
        if(!created) continue;
        a.roles[id]=created.id; await saveAliases(); id=created.id; roles.set(id,created);
      }
      const role=roles.get(id);
      if(!role.editable) {
        if(role.name!==r.name||role.permissions.bitfield.toString()!==r.permissions||role.color!==r.color||role.hoist!==r.hoist||role.mentionable!==r.mentionable) errors.push('Role above bot or uneditable: '+r.name);
        continue;
      }
      const options={name:r.name,permissions:BigInt(r.permissions),hoist:r.hoist,mentionable:r.mentionable,reason};
      if(r.colors) options.colors=r.colors; else options.color=r.color;
      if(guild.features.includes('ROLE_ICONS')) options.unicodeEmoji=r.unicodeEmoji||null;
      if(await attempt('Edit role '+r.name,()=>role.edit(options))) counts.roles++;
    }
    const everyone=s.roles.find(r=>r.id===guild.id);
    if(guild.roles.everyone.permissions.bitfield.toString()!==everyone.permissions) await attempt('Restore @everyone permissions',()=>guild.roles.everyone.setPermissions(BigInt(everyone.permissions),reason));
    roles=await guild.roles.fetch();
    const positions=s.roles.filter(r=>!r.managed&&r.id!==guild.id&&roles.get(resolve(a.roles,r.id))?.editable).map(r=>({role:resolve(a.roles,r.id),position:r.position}));
    if(positions.length) await attempt('Role hierarchy',()=>guild.roles.setPositions(positions));
    const channels=await guild.channels.fetch();
    for(const c of [...s.channels].sort((x,y)=>(x.type===4?0:1)-(y.type===4?0:1)||x.position-y.position)) {
      let id=resolve(a.channels,c.id);
      let ch=channels.get(id);
      if(c.parentId&&!guild.channels.cache.has(resolve(a.channels,c.parentId))) {errors.push('Missing parent for '+c.name);continue;}
      if(ch&&ch.type!==c.type){errors.push('Channel type changed: '+c.name);continue;}
      const opts=channelOptions(c,a.channels,a.roles,guild,members);
      const result=await attempt('Restore channel '+c.name,()=>ch?ch.edit(opts):guild.channels.create({...opts,type:c.type}));
      if(!result) continue;
      if(!ch){a.channels[id]=result.id;await saveAliases();channels.set(result.id,result);}
      counts.channels++;
    }
    await attempt('Channel positions',()=>guild.channels.setPositions(s.channels.filter(c=>guild.channels.cache.has(resolve(a.channels,c.id))).map(c=>({channel:resolve(a.channels,c.id),position:c.position}))));
    const desiredRoles=new Set(s.roles.map(r=>resolve(a.roles,r.id)));
    for(const m of s.members) {
      const member=members.get(m.id);
      if(!member) {errors.push('Member no longer present: '+m.id);continue;}
      const want=new Set(m.roles.map(id=>resolve(a.roles,id)));
      // Discord role assignment depends on the target role hierarchy, not whether the member can be kicked or moderated.
      const add=[...want].filter(id=>!member.roles.cache.has(id));
      const remove=[...member.roles.cache.keys()].filter(id=>id!==guild.id&&!want.has(id)&&!guild.roles.cache.get(id)?.managed);
      let changed=false;
      for(const [verb,ids] of [['add',add],['remove',remove]]) for(const id of ids) {
        const role=guild.roles.cache.get(id);
        if(!role||!role.editable||role.managed||id===ACCESS_ROLE&&verb==='remove') {errors.push('Cannot '+verb+' role '+id+' for '+m.id);continue;}
        if(await attempt(verb+' role '+id+' for '+m.id,()=>member.roles[verb](id,reason))) changed=true;
      }
      if(changed) counts.members++;
    }
    // Old snapshots lack moderation data: never interpret missing data as an empty ban list.
    if(Array.isArray(s.bans)){
      if(!me.permissions.has(PermissionFlagsBits.BanMembers)) errors.push('Cannot restore bans: missing Ban Members permission');
      else {
        const current=await attempt('Fetch current bans',()=>fetchAllBans(guild));
        if(current){
          const wanted=new Map(s.bans.map(b=>[b.id,b]));
          const existing=new Set(current.map(b=>b.id));
          for(const b of current) if(!wanted.has(b.id)){
            if(await attempt('Unban '+b.id,async()=>{await guild.bans.remove(b.id,reason);unbanned.add(b.id);return true;})) counts.bans++;
          }
          for(const b of s.bans) if(!existing.has(b.id)){
            if(await attempt('Restore ban '+b.id,async()=>{await guild.bans.create(b.id,{reason:b.reason||reason,deleteMessageSeconds:0});return true;})) counts.bans++;
          }
        }
      }
    } else errors.push('Selected backup predates ban recovery; bans unchanged.');
    for(const m of s.members){
      if(!Object.hasOwn(m,'timeoutUntil')) continue;
      const member=members.get(m.id);
      if(!member) continue;
      const now=Date.now();
      const desired=m.timeoutUntil>now?m.timeoutUntil:null;
      const current=member.communicationDisabledUntilTimestamp>now?member.communicationDisabledUntilTimestamp:null;
      if(current===desired) continue;
      if(!me.permissions.has(PermissionFlagsBits.ModerateMembers)||!member.moderatable){errors.push('Cannot restore timeout for '+m.id);continue;}
      if(await attempt('Restore timeout '+m.id,()=>member.disableCommunicationUntil(desired,reason))) counts.timeouts++;
    }
    if(!s.members.some(m=>Object.hasOwn(m,'timeoutUntil'))) errors.push('Selected backup predates timeout recovery; timeouts unchanged.');
    const settings={...s.settings,reason};
    for(const key of ['afkChannelId','systemChannelId','rulesChannelId','publicUpdatesChannelId']){
      if(key in settings){const id=settings[key];delete settings[key];if(!id||guild.channels.cache.has(resolve(a.channels,id)))settings[key.slice(0,-2)]=id?resolve(a.channels,id):null;}
    }
    await attempt('Server settings',()=>guild.edit(settings));
    const rules=await guild.autoModerationRules.fetch();
    for(const r of s.rules||[]){
      const opts={name:r.name,eventType:r.eventType,triggerMetadata:r.triggerMetadata,actions:r.actions.map(action=>({...action,metadata:action.metadata?.channelId?{...action.metadata,channelId:resolve(a.channels,action.metadata.channelId)}:action.metadata})),enabled:r.enabled,exemptRoles:r.exemptRoles.map(id=>resolve(a.roles,id)),exemptChannels:r.exemptChannels.map(id=>resolve(a.channels,id)),reason};
      const existing=rules.get(resolve(a.rules,r.id));
      const result=await attempt('AutoMod '+r.name,()=>existing?existing.edit(opts):guild.autoModerationRules.create({...opts,triggerType:r.triggerType}));
      if(result){counts.rules++;if(!existing){a.rules[resolve(a.rules,r.id)]=result.id;await saveAliases();}}
    }
    // Do not delete anything if restoration was incomplete. Also retain managed roles,
    // the recovery role, and all channels outside the supported channel types.
    if(!errors.length) {
      const wantedChannels=new Set(s.channels.map(c=>resolve(a.channels,c.id)));
      const wantedRules=new Set((s.rules||[]).map(r=>resolve(a.rules,r.id)));
      for(const r of (await guild.autoModerationRules.fetch()).values()) if(!wantedRules.has(r.id)) {if(await attempt('Delete extra AutoMod '+r.name,()=>r.delete(reason)))counts.removed++;}
      for(const c of [...(await guild.channels.fetch()).values()].filter(Boolean).sort((x,y)=>(x.type===4?1:0)-(y.type===4?1:0))) {
        if(errors.length) break;
        if(TYPES.has(c.type)&&!wantedChannels.has(c.id)&&await attempt('Delete extra channel '+c.name,()=>c.delete(reason)))counts.removed++;
      }
      for(const r of (await guild.roles.fetch()).values()){
        if(errors.length)break;
        if(r.id!==guild.id&&r.id!==ACCESS_ROLE&&!r.managed&&!desiredRoles.has(r.id)){
          if(!r.editable){errors.push('Cannot delete extra role '+r.name);break;}
          if(await attempt('Delete extra role '+r.name,()=>r.delete(reason)))counts.removed++;
        }
      }
    }
    // Reapply positions after extra resources have been removed, then verify live state.
    const finalRoles=await guild.roles.fetch();
    const finalPositions=s.roles.filter(r=>!r.managed&&r.id!==guild.id&&finalRoles.get(resolve(a.roles,r.id))?.editable).map(r=>({role:resolve(a.roles,r.id),position:r.position}));
    if(finalPositions.length) await attempt('Final role ordering',()=>guild.roles.setPositions(finalPositions));
    const finalChannels=await guild.channels.fetch();
    const finalChannelPositions=s.channels.filter(c=>finalChannels.has(resolve(a.channels,c.id))).map(c=>({channel:resolve(a.channels,c.id),position:c.position}));
    if(finalChannelPositions.length) await attempt('Final channel ordering',()=>guild.channels.setPositions(finalChannelPositions));
    const verifiedRoles=await guild.roles.fetch();
    const verifiedChannels=await guild.channels.fetch();
    for(const r of s.roles){
      const actual=verifiedRoles.get(resolve(a.roles,r.id));
      if(!actual){errors.push('Verification: missing role '+r.name);continue;}
      if(actual.name!==r.name||actual.permissions.bitfield.toString()!==r.permissions||actual.rawPosition!==r.position||actual.color!==r.color||actual.hoist!==r.hoist||actual.mentionable!==r.mentionable) errors.push('Verification: role differs '+r.name);
    }
    for(const c of s.channels){
      const actual=verifiedChannels.get(resolve(a.channels,c.id));
      if(!actual){errors.push('Verification: missing channel '+c.name);continue;}
      if(actual.name!==c.name||actual.type!==c.type||actual.rawPosition!==c.position||actual.parentId!==(c.parentId?resolve(a.channels,c.parentId):null)) errors.push('Verification: channel layout differs '+c.name);
      const expected=c.overwrites.map(o=>[o.type===0?resolve(a.roles,o.id):o.id,o.type,o.allow,o.deny].join(':')).sort();
      const observed=[...actual.permissionOverwrites.cache.values()].map(o=>[o.id,o.type,o.allow.bitfield.toString(),o.deny.bitfield.toString()].join(':')).sort();
      if(JSON.stringify(expected)!==JSON.stringify(observed)) errors.push('Verification: channel permissions differ '+c.name);
    }
    const verifiedMembers=await fetchMembers(guild);
    for(const m of s.members){
      const actual=verifiedMembers.get(m.id);
      if(!actual) continue;
      const expected=m.roles.map(id=>resolve(a.roles,id)).sort();
      const observed=[...actual.roles.cache.keys()].filter(id=>id!==guild.id).sort();
      if(JSON.stringify(expected)!==JSON.stringify(observed)) errors.push('Verification: member roles differ '+m.id);
    }
    await attempt('Kick recovery',async()=>{await recoverKicks(guild,s,verifiedMembers,counts,errors,unbanned);return true;});
    await write(guild.id,'last-report',{at:Date.now(),snapshotAt:s.at,actorId,counts,errors});
    // Resume scheduled rotation after a completed recovery; retain original slot timestamps.
    await write(guild.id,'state',{paused:false,acceptedAt:Date.now()});
    return {counts,errors};
  });
}
