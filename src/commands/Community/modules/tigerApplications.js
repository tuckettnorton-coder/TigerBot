import { isGuildAdmin } from '../../../utils/guildAccess.js';
import {
  ContainerBuilder, MessageFlags, SectionBuilder, SeparatorBuilder, TextDisplayBuilder, ThumbnailBuilder,
} from 'discord.js';
import { Routes, CheckboxGroupBuilder, LabelBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits, StringSelectMenuBuilder } from 'discord.js';

const LEGACY_CONFIG = {
  staff: { label:'Staff', prefix:'STAFF', questions:[
'What is your Discord username?','What is your Minecraft IGN?','How old are you?','What is your Discord server invite link if you have previously owned, managed, or staffed a server?','What was your role on that server and approximately how many members did it have? Use this format: [Invite Link] [Role] [Members]','What past staff, moderation, management, or leadership experience do you have?','What do you think you could do for this community better than other staff members or applicants?','How will you benefit our community if you are accepted as staff?','How mature are you? Rate yourself from 1–10 and explain why.','How active are you? Rate yourself from 1–10 and explain how many hours per day or week you can be active.','What is your time zone, and what times are you usually available?','How would you handle an argument or conflict between two members?','What would you do if a member became disrespectful or aggressive toward you?','What would you do if you saw another staff member abusing their permissions or breaking the rules?','How would you open and properly handle a ticket conversation with a member who needs help?',"What would you do if you did not know the answer to a member's question or did not know how to solve their problem?",'How many giveaways or quickdrops can you realistically host or help with per week? 2–5 are expected.','What real-life skills do you have that would be useful as a staff member? Please explain your communication, teamwork, leadership, organization, problem-solving, or customer-service skills.','How would you handle making a mistake as a staff member?','Is there anything else we should know about you, and do you agree that you will not beg, pressure, or repeatedly ask for your application to be accepted? What is your Minecraft username?']},
  builder:{label:'Builder/Digger',prefix:'BUILDER',questions:[
'What is your Minecraft username?','How old are you?','What timezone are you in?','Have you worked as a builder for any Minecraft servers before? If yes, please explain your experience.','Do you have a portfolio, screenshots, videos, or examples of builds you have created? If yes, please provide them.','What types of Minecraft builds are you most experienced with? (Examples: houses, shops, bases, farms, spawn areas, towns, medieval builds, modern builds, etc.)','Why do you want to become a Builder for our server?','What do you think makes someone a good Minecraft builder?','How would you handle criticism or requested changes to one of your builds?','How well can you follow a specific build style, design, schematic, or instructions given by a customer or staff member?','How fast can you realistically complete a building project? Please give an estimated timeframe based on the size and complexity of the project.','How active are you, and how many hours per week can you realistically spend building for the server?','How would you handle a customer who is unhappy with your finished build and requests changes?', "What would you do if you realized you made a major mistake while working on someone's build?",'Are you comfortable working as part of a team with other builders, staff members, and customers? Please explain.','What building tools or techniques are you experienced with? (Examples: WorldEdit, Axiom, Litematica, schematics, redstone, terraforming, etc.)',"Do you understand that you must not copy, steal, leak, or distribute another customer's private build, schematic, coordinates, or information without permission?",'Do you understand that scamming a customer, stealing their items, griefing their base, blowing up or damaging their base after completing a project, or intentionally abusing your builder permissions will result in immediate demotion and a ban from our server?','If you were given access to sensitive areas, items, or permissions while completing a build, how would you make sure that you do not abuse that access?','Is there anything else you would like us to know about your building experience, skills, availability, or why you believe you would be a good Builder for our server?']},
};
export const APP_CONFIG = {
  "staff": {
    "label": "Staff",
    "prefix": "STAFF",
    "questions": [
      "What are your Discord username and Minecraft IGN? Please use the format: Discord: [username] | Minecraft: [IGN].",
      "How old are you?",
      "What is your time zone, and how much time can you dedicate to being active each day?",
      "What previous staff or management experience do you have? Include server links, positions, and member counts.",
      "Why do you want to join the Tiger Market staff team, and what sets you apart from other applicants?",
      "How would you contribute to the growth of our community?",
      "How mature would you consider yourself on a scale of 1–10, and why?",
      "How would you handle an argument between two members?",
      "How would you handle a disrespectful or aggressive member?",
      "What would you do if another staff member abused their permissions?",
      "How would you handle a support ticket if you didn't know the answer?",
      "What experience do you have with Discord bots, permissions, roles, and moderation tools?",
      "How would you handle a Discord server raid or spam attack?",
      "How would you help improve staff performance and organization?",
      "How many giveaways or quickdrops can you host per week?",
      "How long have you played DonutSMP, and what is your total playtime?",
      "What is your current net worth on DonutSMP?",
      "How many vouchers do you have, and can you provide proof?",
      "Have you ever been banned, punished, or accused of scamming? If so, explain.",
      "How would you identify and handle a potential scammer or IRL trader?",
      "Why should we trust you with valuable items, money, and staff permissions?",
      "Is there anything else we should know about you?",
      "Have you read the rules?"
    ]
  },
  "builder": {
    "label": "Builder/Digger",
    "prefix": "BUILDER",
    "questions": [
      "What are your Discord username and Minecraft IGN? Please use the format: Discord: [username] | Minecraft: [IGN].",
      "How old are you?",
      "What is your time zone, and how many hours per week can you dedicate to building or digging?",
      "What previous building or digging experience do you have, and can you provide screenshots, videos, or examples of your work?",
      "What types of builds are you most experienced with?",
      "Why do you want to become a Builder/Digger at Tiger Market?",
      "How would you rate your building and digging skills from 1–10?",
      "What tools are you experienced with, such as Litematica, Axiom, or WorldEdit?",
      "How well can you follow schematics and customer instructions?",
      "How quickly can you complete small, medium, and large projects?",
      "How would you handle an unhappy customer or a mistake in their build?",
      "Are you comfortable working with other builders and staff members?",
      "How long have you played DonutSMP, and what is your total playtime?",
      "How many vouchers do you have, and can you provide proof?",
      "Have you ever been banned, punished, or accused of scamming? If so, explain.",
      "Why should we trust you with customers' bases, coordinates, items, and money?",
      "Is there anything else we should know about you?",
      "Have you read the rules?"
    ]
  }
};
const questionsFor=a=>a.questions||LEGACY_CONFIG[a.type].questions;
const PENDING='1517280493442437160',ACCEPTED='1517280558747750561',DENIED='1517280619141267620',STAFF_ROLE='1513634231480483991',BUILDER_ROLE='1584402962455724052',COOLDOWN=14*24*60*60*1000;
const k=(g,id)=>'guild:'+g+':tiger_application:'+id, ak=(g,u,t)=>'guild:'+g+':tiger_application_active:'+u+':'+t, ck=(g,u,t)=>'guild:'+g+':tiger_application_cooldown:'+u+':'+t, counter=g=>'guild:'+g+':tiger_application_counter';
export function durationText(ms){let s=Math.max(0,Math.floor(ms/1000)),d=Math.floor(s/86400);s%=86400;let h=Math.floor(s/3600);s%=3600;let m=Math.floor(s/60);s%=60;const p=[];if(d)p.push(d+' day'+(d===1?'':'s'));if(h)p.push(h+' hour'+(h===1?'':'s'));if(m)p.push(m+' minute'+(m===1?'':'s'));if(s||!p.length)p.push(s+' second'+(s===1?'':'s'));return p.join(', ')}
export function formatDate(v){return new Date(v).toLocaleString('en-US',{dateStyle:'long',timeStyle:'medium'})}
export async function getApplication(client,g,id){return client.db.get(k(g,id),null)}
export async function saveApplication(client,a){await client.db.set(k(a.guildId,a.id),a);return a}
export async function getActive(client,g,u,t){if(!g)return null;const id=await client.db.get(ak(g,u,t),null);if(!id)return null;const a=await getApplication(client,g,id);return a&&APP_CONFIG[a.type]&&['draft','in_progress','completed'].includes(a.status)?a:null}
async function nextId(client,g,t){const n=(Number(await client.db.get(counter(g),0))||0)+1;await client.db.set(counter(g),n);return APP_CONFIG[t].prefix+'-'+String(n).padStart(4,'0')}
export async function startApplication(client,guild,user,type){const c=APP_CONFIG[type];if(!c)return{error:'This application type is no longer available.'};const old=await getActive(client,guild.id,user.id,type);if(old)return{error:'You already have an active application: '+old.id};const until=Number(await client.db.get(ck(guild.id,user.id,type),0))||0;if(until>Date.now()&&!isGuildAdmin(guild,user.id))return{error:'You may apply for '+c.label+' again after '+formatDate(until)+'.'};try{await user.createDM()}catch{return{error:'Please enable your Discord DMs before starting an application.'}}const a={id:await nextId(client,guild.id,type),guildId:guild.id,userId:user.id,type,questions:[...c.questions],status:'draft',currentQuestion:0,answers:[],createdAt:Date.now(),startedAt:null,completedAt:null,durationMs:null,username:user.tag,displayName:user.displayName||user.username,minecraftIgn:null,pendingMessageIds:[],reviewDraft:null};await saveApplication(client,a);await client.db.set(ak(guild.id,user.id,type),a.id);try{const dm=await user.createDM();await dm.send({embeds:[introEmbed(type)],components:[introButtons(type,guild.id)]})}catch{await client.db.delete?.(k(guild.id,a.id)).catch?.(()=>{});await client.db.delete?.(ak(guild.id,user.id,type)).catch?.(()=>{});return{error:'Please enable your Discord DMs before starting an application.'}}return{app:a}}
export async function beginApplication(client,a){a.startedAt=Date.now();a.status='in_progress';a.currentQuestion=0;await saveApplication(client,a);await sendQuestion(client,a)}
export async function cancelApplication(client,a){a.status='cancelled';a.cancelledAt=Date.now();a.answers=[];a.completedAt=null;a.durationMs=null;await saveApplication(client,a);await client.db.delete?.(ak(a.guildId,a.userId,a.type)).catch?.(()=>{})}
export async function recordAnswer(client,a,text,message){
  if(a.status!=='in_progress'||!APP_CONFIG[a.type])return;
  const questions=questionsFor(a),q=questions[a.currentQuestion],answer=String(text||'').trim();
  const attachments=Array.from(message?.attachments?.values()||[],f=>({id:f.id,name:f.name,channelId:message.channelId,messageId:message.id}));
  if(!q||(!answer&&!attachments.length))return;
  a.answers.push({question:q,answer:answer||'File attachment(s) only',attachments});
  if(answer&&/^What are your Discord username and Minecraft IGN\?/i.test(q)){
    const ign=answer.match(/\b(?:Minecraft(?:\s+(?:IGN|username))?|IGN)\s*:\s*([A-Za-z0-9_]{3,16})\b/i);
    if(ign)a.minecraftIgn=ign[1];
  }else if(answer&&(/^What is your Minecraft IGN/i.test(q)||/^What is your Minecraft username/i.test(q)))a.minecraftIgn=answer;
  a.currentQuestion++;
  if(a.currentQuestion>=questions.length){a.status='completed';await saveApplication(client,a);return sendCompletion(client,a)}
  await saveApplication(client,a);await sendQuestion(client,a)
}
// Fetch the original Discord message to obtain a fresh attachment URL.
async function resolveFile(client,f){
  const channel=await client.channels.fetch(f.channelId);
  const msg=await channel.messages.fetch({message:f.messageId,force:true});
  const attachment=msg.attachments.get(f.id);
  if(!attachment)throw new Error('Attachment is unavailable: '+f.name);
  return {attachment:attachment.url,name:attachment.name||f.name||'attachment'};
}
async function postApplication(client,ch,a,status,review=false){
  const sent=[],copies=[];
  try{
    // Discord's 6000-character limit is per message, not per embed.
    for(const embed of buildEmbeds(a,status)){
      sent.push(await ch.send({embeds:[embed],allowedMentions:{parse:[]}}));
    }
    for(const [index,answer] of a.answers.entries()){
      for(const [j,file] of (answer.attachments||[]).entries()){
        const source=review?file:(a.attachmentCopies||[]).find(x=>x.question===index&&x.index===j)||file;
        const upload=await resolveFile(client,source);
        const m=await ch.send({content:a.id+' — Question '+(index+1)+' — Attachment '+(j+1),files:[upload],allowedMentions:{parse:[]}});
        sent.push(m);
        const stored=m.attachments.first();
        if(!stored)throw new Error('Discord did not return the uploaded file.');
        copies.push({question:index,index:j,id:stored.id,name:stored.name,channelId:ch.id,messageId:m.id});
      }
    }
    if(review)sent.push(await ch.send({content:a.id+' — Review application',components:[reviewButtons(a.id)],allowedMentions:{parse:[]}}));
    return {ids:sent.map(m=>m.id),copies};
  }catch(e){
    for(const m of sent)await m.delete().catch(()=>{});
    throw e;
  }
}
export async function submitApplication(client,a){
  if(a.status!=='completed')return;
  if(!a.completedAt)a.completedAt=Date.now();
  if(a.durationMs==null)a.durationMs=a.completedAt-a.startedAt;
  a.status='pending';
  const ch=await client.channels.fetch(PENDING).catch(()=>null);
  if(!ch?.isTextBased()){a.status='completed';await saveApplication(client,a);throw new Error('Pending application channel is unavailable.');}
  try{
    const posted=await postApplication(client,ch,a,'🟡 Pending',true);
    a.pendingMessageIds=posted.ids;
    a.attachmentCopies=posted.copies;
  }catch(e){
    a.status='completed';a.pendingMessageIds=[];await saveApplication(client,a);throw e;
  }
  await saveApplication(client,a);await client.db.delete?.(ak(a.guildId,a.userId,a.type)).catch?.(()=>{});
}
function buildEmbeds(a,status){
  const c=APP_CONFIG[a.type];
  const meta=[
    '**Applicant:** <@'+a.userId+'>',
    '**Discord:** '+(a.username||'Unknown'),
    '**Minecraft:** '+(a.minecraftIgn||'Not provided'),
    '**Type:** '+c.label,
    '**Application ID:** '+a.id,
    '**Status:** '+status,
    '**Started:** '+(a.startedAt?formatDate(a.startedAt):'Not started'),
    '**Completed:** '+(a.completedAt?formatDate(a.completedAt):'Not completed'),
    '**Time Taken:** '+(a.durationMs!=null?durationText(a.durationMs):'Not completed')
  ];
  if(a.status==='approved')meta.push('**Accepted By:** <@'+a.reviewedBy+'>','**Acceptance Reason:** '+(a.reviewReason||'No reason provided'),'**Acceptance Date/Time:** '+formatDate(a.reviewedAt));
  if(a.status==='denied')meta.push('**Denied By:** <@'+a.reviewedBy+'>','**Denial Reason:** '+(a.reviewReason||'No reason provided'),'**Date/Time Denied:** '+formatDate(a.reviewedAt),'**Next Eligible Application Date:** '+formatDate(a.cooldownUntil));
  const embeds=[];
  let e=new EmbedBuilder().setTitle(c.label+' Application — '+a.id).setDescription(meta.join('\n')).setTimestamp();
  let fieldCount=0,total=meta.join('\n').length;
  for(const [i,x] of a.answers.entries()){
    const name=('Question '+(i+1)+': '+x.question).slice(0,256);
    const count=x.attachments?.length||0;
    const note=count?'\n📎 '+count+' downloadable attachment(s) posted separately for this question.':'';
    const value=String(x.answer||'No answer').slice(0,1024-note.length)+note;
    if(fieldCount>=25 || total+name.length+value.length>5600){
      embeds.push(e);
      e=new EmbedBuilder().setTitle(c.label+' Application — '+a.id+' (continued)').setTimestamp();
      fieldCount=0; total=0;
    }
    e.addFields({name,value,inline:false});
    fieldCount++; total+=name.length+value.length;
  }
  embeds.push(e);
  return embeds;
}
function reviewButtons(id){return new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tigerapp:accept:'+id).setLabel('Accept').setEmoji('✅').setStyle(ButtonStyle.Success),new ButtonBuilder().setCustomId('tigerapp:deny:'+id).setLabel('Deny').setEmoji('❌').setStyle(ButtonStyle.Danger))}
function submitButtons(id){return new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tigerapp:submit:'+id).setLabel('Submit Application').setEmoji('✅').setStyle(ButtonStyle.Success),new ButtonBuilder().setCustomId('tigerapp:cancel:'+id).setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Danger))}
function introButtons(t,guildId){return new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tigerapp:start:'+t+':'+guildId).setLabel('Start Application').setEmoji('📝').setStyle(ButtonStyle.Primary),new ButtonBuilder().setCustomId('tigerapp:cancelintro:'+t).setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Secondary))}
function cancelButton(id){return new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tigerapp:cancel:'+id).setLabel('Cancel Application').setEmoji('❌').setStyle(ButtonStyle.Danger))}
function introEmbed(t){return new EmbedBuilder().setTitle(APP_CONFIG[t].label+' Application').setDescription('Welcome to the application. You will be asked a series of questions through DM. Please answer every question honestly and completely. You can cancel your application at any time.').setFooter({text:'Click Start Application when you are ready.'})}
async function sendQuestion(client,a){const u=await client.users.fetch(a.userId),c=APP_CONFIG[a.type];await u.send({embeds:[new EmbedBuilder().setTitle(c.label+' Application').setDescription('**Question '+(a.currentQuestion+1)+' / '+questionsFor(a).length+'**\n\n'+questionsFor(a)[a.currentQuestion]+'\n\nPlease send your answer as your next DM message. You may attach photos or other files with or without text.')],components:[cancelButton(a.id)]})}
async function sendCompletion(client,a){const u=await client.users.fetch(a.userId);await u.send({embeds:[new EmbedBuilder().setTitle('Application Complete').setDescription('You have completed all questions. Please submit your application when you are ready.')],components:[submitButtons(a.id)]})}
export function publicStaffPanel(iconURL) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId('tigerapp:select')
    .setPlaceholder('Choose an application')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(
      { label: 'Helper', value: 'staff', description: 'Apply to join the staff team', emoji: '🛡️' },
      { label: 'Builder/Digger', value: 'builder', description: 'Apply to join the builder and digger team', emoji: '🛠️' },
    );
  const panel = new ContainerBuilder().setAccentColor(0xf5b900);
  const heading = new TextDisplayBuilder().setContent('# 🚀 Join the Tiger Market Team');
  if (iconURL) {
    panel.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(heading)
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(iconURL)));
  } else {
    panel.addTextDisplayComponents(heading);
  }

  panel
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      "We're looking for active Helpers and Builders/Diggers to welcome new members, answer questions, and bring DonutSMP projects to life."
    ))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent([
      '**What we look for**',
      '• **Activity** — Spend time in Tiger Market chats and voice channels.',
      '• **Community knowledge** — Know our rules and how our services work.',
      '• **Professionalism** — Be patient, respectful, and helpful.',
      '',
      '**What to expect**',
      '• Senior staff review applications. Allow **1–5 days** depending on how many we receive.',
      '• **Helpers** volunteer their time. **Builders/Diggers** follow Tiger Market’s project and payment rules.',
      '• **Do not ping staff to check your application.** Doing so will result in an immediate denial.',
      '',
      'Choose **Helper** or **Builder/Digger** below, then check your DMs to apply.',
    ].join('\n')))
    .addSeparatorComponents(new SeparatorBuilder())
    .addActionRowComponents(new ActionRowBuilder().addComponents(menu));

  return { flags: MessageFlags.IsComponentsV2, components: [panel] };
}
export async function handlePublicApplication(i, client, type) {
  if (!i.guild || !['staff', 'builder'].includes(type)) {
    return i.reply({ content: 'Please select a valid application type in the server.', ephemeral: true });
  }
  await i.deferReply({ ephemeral: true });
  const result = await startApplication(client, i.guild, i.user, type);
  return i.editReply({ content: result.error || 'Check your DMs for the application start panel.' });
}
export function publicPanel(t){const c=APP_CONFIG[t];return{embeds:[new EmbedBuilder().setTitle(c.label+' Application').setDescription('Interested in joining our '+c.label+' Team?\n\nComplete the application through DM. Please answer every question honestly and provide detailed answers where appropriate. Your application will be reviewed by the appropriate staff members.')],components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tigerapp:public:'+t).setLabel('Start Application').setEmoji('📝').setStyle(ButtonStyle.Primary))]}}
export async function authorized(i){return Boolean(i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)||i.member?.roles?.cache?.has(STAFF_ROLE))}
async function disableReview(client,a,i){
  // Delete the saved application posts directly, even if message history can't be fetched.
  const ids=new Set(a.pendingMessageIds||[]);
  for(const copy of a.attachmentCopies||[]){
    if(copy.channelId===PENDING&&copy.messageId)ids.add(copy.messageId);
  }
  if(i.channelId===PENDING&&i.message?.id&&i.isModalSubmit())ids.add(i.message.id);
  const failures=[];
  for(const id of ids){
    try{
      await client.rest.delete(Routes.channelMessage(PENDING,id));
    }catch(e){
      if(e.code===10008)continue; // Already gone.
      failures.push(id);
      console.error('Pending application cleanup failed',a.id,PENDING,id,e.code,e.message);
    }
  }
  if(!ids.size||failures.length){
    const detail=ids.size?failures.length+' pending message(s) could not be deleted.':'No pending message IDs were available.';
    console.warn('Application '+a.id+': '+detail);
    await i.followUp({content:'Decision saved for '+a.id+'. '+detail+' Check the bot logs.',ephemeral:true})
      .catch(e=>console.warn('Could not report cleanup failure',e.message));
  }
}
async function sendFinal(client,a,chId,status){const ch=await client.channels.fetch(chId).catch(()=>null);if(!ch?.isTextBased())throw new Error('Final application channel unavailable; pending files retained.');await postApplication(client,ch,a,status);}
export async function processReview(client,i,a,action,reason){
  const respond=async(content)=>i.isModalSubmit()?i.followUp({content,ephemeral:true}):i.deferred||i.replied?i.editReply({content,embeds:[],components:[]}):i.reply({content,ephemeral:true});
  if(!APP_CONFIG[a.type])return respond('This application type is no longer available.');
  if(a.status!=='pending')return respond('This application has already been processed.');
const guild=await client.guilds.fetch(a.guildId).catch(()=>null),member=guild?await guild.members.fetch(a.userId).catch(()=>null):null;if(action==='accept'){if(!member)return respond('The applicant is no longer in the server. The application remains pending.');const role=guild.roles.cache.get(a.type==='builder'?BUILDER_ROLE:STAFF_ROLE),me=guild.members.me||await guild.members.fetchMe().catch(()=>null);if(!role)return respond('The required staff role was not found. The application remains pending.');if(!me?.permissions.has(PermissionFlagsBits.ManageRoles))return respond('I do not have Manage Roles permission. The application remains pending.');if(role.position>=me.roles.highest.position)return respond('The staff role is not below my highest role. The application remains pending.');try{await member.roles.add(role)}catch(e){return respond('Role assignment failed: '+e.message+'. The application remains pending.')}a.status='approved';a.reviewedBy=i.user.id;a.reviewReason=reason;a.reviewedAt=Date.now();await saveApplication(client,a);if(!i.isModalSubmit())await respond('Application accepted and the required role was assigned.');await sendFinal(client,a,ACCEPTED,'🟢 Accepted');await disableReview(client,a,i);await member.user.send({embeds:[new EmbedBuilder().setTitle('🎉 Application Accepted').setDescription('Congratulations! Your **'+APP_CONFIG[a.type].label+' Application** has been accepted.\n\n**Accepted By:** <@'+i.user.id+'>\n**Reason:** '+reason)]}).catch(()=>{})}else{a.status='denied';a.reviewedBy=i.user.id;a.reviewReason=reason;a.reviewedAt=Date.now();a.cooldownUntil=Date.now()+COOLDOWN;await saveApplication(client,a);await client.db.set(ck(a.guildId,a.userId,a.type),a.cooldownUntil);if(!i.isModalSubmit())await respond('Application denied and the 14-day cooldown was started.');await sendFinal(client,a,DENIED,'🔴 Denied');await disableReview(client,a,i);const u=await client.users.fetch(a.userId).catch(()=>null);await u?.send({embeds:[new EmbedBuilder().setTitle('Application Update').setDescription('Your **'+APP_CONFIG[a.type].label+' Application** has been denied.\n\n**Denied By:** <@'+i.user.id+'>\n**Reason:** '+reason+'\n\nYou may apply for '+APP_CONFIG[a.type].label+' again after:\n**'+formatDate(a.cooldownUntil)+'**\n\nYou are still allowed to apply for the other positions during this cooldown.')]}).catch(()=>{})}}
async function findById(client,guildId,id){if(guildId)return getApplication(client,guildId,id);for(const g of client.guilds.cache.values()){const a=await getApplication(client,g.id,id);if(a)return a}return null}
export async function handleButton(i,client){const p=i.customId.split(':'),action=p[1],v=p[2];if(action==='public')return handlePublicApplication(i,client,v);let a;if(action==='start'){await i.deferUpdate();try{const guildId=p[3]||i.guildId;a=await getActive(client,guildId,i.user.id,v);if(!a)return i.editReply({content:'This application is no longer active. Please use the public panel again.',embeds:[],components:[]});await beginApplication(client,a);return i.editReply({embeds:[new EmbedBuilder().setTitle(APP_CONFIG[a.type].label+' Application Started').setDescription('Your timer started now. Your first question is below.')],components:[]})}catch(e){return i.editReply({content:'❌ I could not start the application: '+e.message,embeds:[],components:[]}).catch(()=>{})}}a=await findById(client,i.guildId,v);if(!a||!APP_CONFIG[a.type])return i.reply({content:'Application not found or no longer available.',ephemeral:true});if((action==='accept'||action==='deny')&&!await authorized(i))return i.reply({content:'You do not have permission to manage applications.',ephemeral:true});if(i.user.id!==a.userId&&(action!=='accept'&&action!=='deny'))return i.reply({content:'This application does not belong to you.',ephemeral:true});if(action==='cancelintro'){await cancelApplication(client,a);return i.update({embeds:[new EmbedBuilder().setTitle('Application Cancelled').setDescription('Your application was cancelled.')],components:[]})}if(action==='cancel'){const row=new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tigerapp:yescancel:'+a.id).setLabel('Yes, Cancel').setEmoji('✅').setStyle(ButtonStyle.Danger),new ButtonBuilder().setCustomId('tigerapp:continue:'+a.id).setLabel('Continue Application').setEmoji('↩️').setStyle(ButtonStyle.Secondary));return i.update({embeds:[new EmbedBuilder().setTitle('Cancel Application?').setDescription('Are you sure you want to cancel your application?\n\nAll answers you have provided will be discarded.')],components:[row]})}if(action==='yescancel'){await cancelApplication(client,a);return i.update({embeds:[new EmbedBuilder().setTitle('Application Cancelled').setDescription('Your application was cancelled. All answers were discarded.')],components:[]})}if(action==='continue'){if(a.status==='completed')return sendCompletion(client,a);return i.update({embeds:[new EmbedBuilder().setTitle(APP_CONFIG[a.type].label+' Application').setDescription('**Question '+(a.currentQuestion+1)+' / '+questionsFor(a).length+'**\n\n'+questionsFor(a)[a.currentQuestion])],components:[cancelButton(a.id)]})}if(action==='submit'){
  if(a.status!=='completed')return i.reply({content:'This application is not ready to be submitted.',ephemeral:true});
  await i.deferReply({ephemeral:true});
  try{
    await submitApplication(client,a);
    await i.user.send({embeds:[new EmbedBuilder()
      .setColor(0x57F287)
      .setTitle('✅ Application Submitted')
      .setDescription('Your application has been successfully submitted and will be reviewed by high staff. Please wait patiently for a response.')
      .setFooter({text:'Application ID: '+a.id})]}).catch(e=>console.warn('Could not DM application submission confirmation for '+a.id+': '+e.message));
    return i.editReply({content:'✅ Your application '+a.id+' has been submitted for review.'});
  }catch(e){
    return i.editReply({content:'❌ I could not submit your application: '+e.message});
  }
}
  if(action==='accept'||action==='deny'){
    if(a.status!=='pending')return i.reply({content:'This application is no longer pending.',ephemeral:true});
    const accept=action==='accept';
    const modal=new ModalBuilder()
      .setCustomId('tigerapp:review:'+action+':'+a.id)
      .setTitle((accept?'Accept ':'Deny ')+APP_CONFIG[a.type].label+' Application')
      .addLabelComponents(
        new LabelBuilder().setLabel(accept?'Acceptance reason':'Denial reason')
          .setDescription((a.username||a.userId)+' • '+a.id)
          .setTextInputComponent(new TextInputBuilder().setCustomId('reason')
            .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500)),
        new LabelBuilder().setLabel('Confirm decision')
          .setDescription(accept?'The applicant will receive the team role.':'The applicant must wait 14 days to reapply for this position.')
          .setCheckboxGroupComponent(new CheckboxGroupBuilder().setCustomId('confirm')
            .setRequired(true).setMinValues(1).setMaxValues(1)
            .addOptions({label:accept?'Accept this application':'Deny this application',value:action}))
      );
    return i.showModal(modal);
  }
}

const activeReviews=new Set();
export async function handleModal(i,client){
  if(i.customId.startsWith('tigerapp:reason:'))
    return i.reply({content:'Please reopen the application to confirm your decision.',ephemeral:true});
  if(!i.customId.startsWith('tigerapp:review:'))return false;
  const [,,action,id]=i.customId.split(':');
  const error=content=>i.followUp({content,ephemeral:true});
  await i.deferUpdate();
  const key=k(i.guildId,id);
  if(activeReviews.has(key))return error('Another review is in progress.');
  activeReviews.add(key);
  try{
    if(!await authorized(i))return await error('You do not have permission to manage applications.');
    const reason=i.fields.getTextInputValue('reason').trim();
    if(!reason||!['accept','deny'].includes(action)||i.fields.getCheckboxGroup('confirm')?.[0]!==action)
      return await error('Please reopen the application, enter a reason and confirm your decision.');
    const a=await getApplication(client,i.guildId,id);
    if(!a||!APP_CONFIG[a.type]||a.status!=='pending')
      return await error('This application is no longer pending.');
    a.reviewDraft=null;
    await processReview(client,i,a,action,reason);
    return true;
  }catch(e){
    // The original message is the public review panel. Never edit it with private errors.
    await error('Application system error: '+e.message).catch(()=>{});
  }finally{
    activeReviews.delete(key);
  }
}
