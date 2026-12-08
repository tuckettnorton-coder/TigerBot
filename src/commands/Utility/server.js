import { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { authorized, listSlots, getStatus, restoreServer, resumeBackups, SLOTS } from '../../services/serverBackupService.js';
const labels={hourly:'Hourly',sixhour:'Every 6 hours',daily:'Every 24 hours'};
const stamp=t=>'<t:'+Math.floor(t/1000)+':f> (<t:'+Math.floor(t/1000)+':R>)';
const deny='Only the designated recovery role or the actual server owner can access server backups.';
export default {
  data:new SlashCommandBuilder().setName('server').setDescription('Server management').addSubcommand(s=>s.setName('backup').setDescription('Open the protected server backup and recovery panel')),
  async execute(interaction) {
    await interaction.deferReply({flags:MessageFlags.Ephemeral});
    if(!await authorized(interaction)) return interaction.editReply(deny);
    const guild=interaction.guild;
    const slots=await listSlots(guild);
    const state=await getStatus(guild);
    const embed=new EmbedBuilder().setTitle('TigerBot | Server Backup & Recovery').setColor(0xD4A017)
      .setDescription('Select one of the three automatic snapshots. No changes are made until you confirm. Deleted messages, managed roles and departed members cannot be restored.')
      .addFields(...Object.keys(SLOTS).map(k=>({name:labels[k],value:slots[k]?stamp(slots[k].at)+'\n'+slots[k].channels.length+' channels • '+slots[k].roles.length+' roles • '+slots[k].members.length+' members':'Not yet available'})),
        {name:'Automatic rotation',value:state.paused?'Paused — '+state.reason:'Active'});
    const choices=Object.keys(SLOTS).filter(k=>slots[k]).map(k=>({label:labels[k],value:k,description:new Date(slots[k].at).toISOString()}));
    const rows=[];
    if(choices.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('tiger_recovery_select').setPlaceholder('Choose a recovery timestamp').addOptions(choices)));
    if(state.paused) rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tiger_recovery_resume').setLabel('Review complete / resume backups').setStyle(ButtonStyle.Secondary)));
    const message=await interaction.editReply({embeds:[embed],components:rows});
    if(!rows.length) return;
    let selected;
    try {
      selected=await message.awaitMessageComponent({time:180000,filter:i=>i.user.id===interaction.user.id&&['tiger_recovery_select','tiger_recovery_resume'].includes(i.customId)});
    } catch {return interaction.editReply({components:[]}).catch(()=>{});}
    await selected.deferUpdate();
    if(!await authorized(selected)) return interaction.editReply({content:deny,embeds:[],components:[]});
    const resume=selected.customId==='tiger_recovery_resume';
    const snapshot=resume?null:slots[selected.values[0]];
    if(!resume&&!snapshot) return interaction.editReply({content:'Invalid snapshot.',embeds:[],components:[]});
    const confirm=new EmbedBuilder().setTitle(resume?'Resume automatic backups?':'Confirm server rollback').setColor(0xE74C3C)
      .setDescription(resume?'Only resume if you have reviewed the current server state. Future scheduled snapshots may replace the stored recovery points.':'Restore '+stamp(snapshot.at)+'? Existing channels, roles, permissions, member assignments and AutoMod may change. Extra channels and roles may be deleted permanently. Messages cannot be recovered. Do not confirm unless you have reviewed the timestamp and understand the impact.');
    const confirmMessage=await interaction.editReply({embeds:[confirm],components:[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tiger_recovery_confirm').setLabel(resume?'Resume backups':'Confirm rollback').setStyle(ButtonStyle.Danger),new ButtonBuilder().setCustomId('tiger_recovery_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary))]});
    let click;
    try{click=await confirmMessage.awaitMessageComponent({time:60000,filter:i=>i.user.id===interaction.user.id&&['tiger_recovery_confirm','tiger_recovery_cancel'].includes(i.customId)});}
    catch{return interaction.editReply({content:'Confirmation expired.',embeds:[],components:[]}).catch(()=>{});}
    await click.deferUpdate();
    if(click.customId==='tiger_recovery_cancel') return interaction.editReply({content:'Cancelled. No changes made.',embeds:[],components:[]});
    if(!await authorized(click)) return interaction.editReply({content:deny,embeds:[],components:[]});
    if(resume){await resumeBackups(guild);return interaction.editReply({content:'Automatic backup rotation resumed.',embeds:[],components:[]});}
    await interaction.editReply({content:'Recovery running. Do not restart TigerBot. A report will be saved to disk; I will also try to send it to you.',embeds:[],components:[]});
    try{
      const latest=(await listSlots(guild))[selected.values[0]];
      if(!latest||latest.at!==snapshot.at) throw new Error('This slot has rotated. Reopen /server backup and select the new timestamp.');
      const result=await restoreServer(guild,snapshot,interaction.user.id);
      const report='Recovery '+(result.errors.length?'completed with issues':'completed')+'.\nRoles processed: '+result.counts.roles+' | Channels: '+result.counts.channels+' | Members updated: '+result.counts.members+' | AutoMod: '+result.counts.rules+' | Extras removed: '+result.counts.removed+'\nIssues: '+result.errors.length+'\n'+result.errors.slice(0,8).join('\n')+'\nAutomatic rotation is paused until you review and resume it.';
      const payload={content:report.slice(0,1950),embeds:[],components:[],allowedMentions:{parse:[]}};
      await interaction.editReply(payload).catch(()=>{});
      await interaction.user.send({content:payload.content,allowedMentions:{parse:[]}}).catch(()=>{});
    }catch(e){
      const message='Recovery stopped: '+e.message+'. Inspect the server before retrying. Existing snapshots are retained.';
      await interaction.editReply({content:message.slice(0,1900),embeds:[],components:[]}).catch(()=>{});
      await interaction.user.send(message.slice(0,1900)).catch(()=>{});
    }
  }
};
