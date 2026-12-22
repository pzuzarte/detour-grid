"use strict";
/* Detour's patterns and engine, kept apart from the page so they can be tested. They're
   the original Detour's: the same pattern codes load in both. The engine is run one tick
   at a time, at 96 ticks per quarter note, and gives the notes that start on that tick.

   Outbox and take() are new here. Outbox holds notes back until just before they're due,
   so Stop can drop them, and ends a note before the same one starts again. take() turns
   what a voice played into a pattern the other grids can paste. */
const MusicShared=typeof Music==='undefined'?null:Music; // From music.js, in the page.
const Detour=(()=>{
const PPQ=96,BAR=PPQ*4,NN=['C','C\u266F','D','E\u266D','E','F','F\u266F','G','A\u266D','A','B\u266D','B'];
const nname=n=>NN[n%12]+(Math.floor(n/12)-1);
const PACES=[[384,'1 bar'],[192,'Half'],[144,'Dotted quarter'],[96,'Quarter'],[72,'Dotted 8th'],[64,'Quarter triplet'],[48,'8th'],[32,'8th triplet'],[24,'16th'],[16,'16th triplet'],[12,'32nd']];
const RULES=[['','None'],['always','Always'],['x1','1 time, then pass'],['x2','2 times, then pass'],['x3','3 times, then pass'],['x4','4 times, then pass'],['x7','7 times, then pass'],['n2','Every 2nd visit'],['n3','Every 3rd visit'],['n4','Every 4th visit'],['n8','Every 8th visit'],['p75','75% chance'],['p50','50% chance'],['p25','25% chance'],['p10','10% chance'],['held','Only while Divert is held']];
const SHORT=r=>r[0]=='x'?'×'+r.slice(1):r[0]=='n'?'1/'+r.slice(1):r[0]=='p'?r.slice(1)+'%':'';
const DIRS=[['f','Forwards'],['b','Backwards'],['p','Back and forth'],['r','Random']];
const PICKS=[['all','All notes'],['low','Lowest note'],['high','Highest note'],['cyc','One at a time'],['rnd','A random note']];
const SOUNDS=[['pluck','Pluck'],['bass','Bass'],['bell','Bell'],['pad','Pad'],['square','Chip']];
// The grids' scales, from music.js, with the whole tone one Detour has always had.
const Music=typeof module!=='undefined'?require('./music.js'):MusicShared;
const SCALES={...Music.SCALES,wholeTone:{name:'Whole tone',intervals:[0,2,4,6,8,10]}};
const clamp=(v,a,b,d)=>Number.isFinite(+v)&&v!==null&&v!==''?Math.min(b,Math.max(a,Math.round(+v))):d;
// The other grids play from 20 to 300 BPM, in tenths, so a shared tempo has to fit.
const cleanBpm=v=>Number.isFinite(+v)&&v!==null&&v!==''?Math.min(300,Math.max(20,Math.round(+v*10)/10)):112;
const oneOf=(v,l,d)=>l.some(x=>x[0]===v)?v:d;

/* ---------- pattern data ---------- */
const VD=[{on:true,pace:48,len:70,pat:'1',plen:1,oct:0,pick:'all',vel:92,ch:1,snd:'pluck',prob:100},
 {on:true,pace:96,len:80,pat:'1',plen:1,oct:-1,pick:'low',vel:96,ch:2,snd:'bass',prob:100},
 {on:false,pace:24,len:60,pat:'1',plen:8,oct:1,pick:'cyc',vel:60,ch:3,snd:'bell',prob:100},
 {on:false,pace:192,len:110,pat:'1',plen:1,oct:0,pick:'all',vel:52,ch:4,snd:'pad',prob:100}];
// A pattern's key, { root, scale }, or null for none, where every note is as good as another.
const cleanKey=k=>k&&Number.isInteger(k.root)&&k.root>=0&&k.root<12&&Object.hasOwn(SCALES,k.scale)?{root:k.root,scale:k.scale}:null;
function norm(o){o=o&&typeof o=='object'?o:{};const st=Array.isArray(o.steps)?o.steps:[],vs=Array.isArray(o.voices)?o.voices:[];
  return{v:1,name:String(o.name||'').slice(0,40),bpm:cleanBpm(o.bpm),key:cleanKey(o.key),swing:clamp(o.swing,0,70,0),size:[4,8,12,16,24,32,48,64].includes(o.size)?o.size:16,pace:oneOf(o.pace,PACES,48),dir:oneOf(o.dir,DIRS,'f'),lift:clamp(o.lift,-24,24,12),
  steps:Array.from({length:64},(_,i)=>{const s=st[i]||{},d=s.d;return{n:[...new Set((Array.isArray(s.n)?s.n:[]).map(x=>clamp(x,0,127,60)))].sort((a,b)=>a-b).slice(0,8),m:['rest','skip'].includes(s.m)?s.m:'note',
    d:d&&oneOf(d.r,RULES,'')?{r:d.r,to:clamp(d.to,0,63,0),el:d.el==null?null:clamp(d.el,0,63,null)}:null}}),
  voices:VD.map((D,i)=>{const v={...D,...vs[i]};return{on:!!v.on,pace:oneOf(v.pace,PACES,D.pace),len:clamp(v.len,5,200,70),pat:(String(v.pat).replace(/[^01]/g,'')+'0'.repeat(16)).slice(0,16),plen:clamp(v.plen,1,16,1),oct:clamp(v.oct,-3,3,0),pick:oneOf(v.pick,PICKS,'all'),vel:clamp(v.vel,1,127,90),ch:clamp(v.ch,1,16,i+1),snd:oneOf(v.snd,SOUNDS,'pluck'),prob:clamp(v.prob,0,100,100)}})}}
const PC={C:0,D:2,E:4,F:5,G:7,A:9,B:11};
const pn=t=>PC[t[0]]+(t[1]=='#'?1:t[1]=='b'?-1:0)+12*(+t.slice(-1)+1);
/* notes: D3+A3 is a chord, - a rest, . a skip. detours: [from, rule, to, otherwise] counted from 1 */
const mk=(name,bpm,size,notes,det,voices,x={})=>{const steps=notes.split(' ').map(t=>t=='-'?{m:'rest'}:t=='.'?{m:'skip'}:{n:t.split('+').map(pn)});
  det.forEach(([f,r,t,e])=>steps[f-1].d={r,to:t-1,el:e?e-1:null});return norm({name,bpm,size,steps,voices,...x})};
const PRE=[
 mk('Ring road',112,16,'D3 A3 D4 F4 C3 G3 C4 E4 Bb2 F3 Bb3 D4 A2 E3 A3 C4',[[4,'n2',1],[8,'x1',1],[12,'p50',9],[16,'p25',5]],[{},{pat:'1'},{on:true,pat:'10010010',plen:8},{on:true,vel:40}]),
 mk('Night bus',92,16,'E3+G3+B3 - E4 D4 - B3 G3 - C3+E3+G3 - D4 E4 - G4 F#4 D4',[[7,'x2',3],[12,'n3',2],[16,'p50',9]],[{snd:'bell',len:120},{pace:96},{on:false},{on:true,pace:384,vel:48}],{swing:30}),
 mk('Roundabout',126,8,'C4 E4 G4 B4 A4 F4 D4 G3',[[4,'x3',2],[6,'n2',1],[8,'p50',5]],[{snd:'square',vel:64,pat:'1101',plen:4,pace:24},{pat:'1011',plen:4,pace:48,pick:'low'},{on:true,pace:32,vel:46,prob:60},{on:false}],{pace:96}),
 mk('Night shift',132,32,'A2 A2 - A2 C3 - A2 G2 A2 A2 - E3 D3 - C3 G2 F2 F2 - F2 A2 - F2 E2 G2 G2 - D3 C3 - B2 G2',[[8,'x1',1],[16,'n3',9],[24,'x1',17],[32,'p25',29]],[{snd:'bass',pace:24,pat:'1011',plen:4,len:50,vel:88},{on:true,snd:'square',pace:48,oct:2,vel:40,prob:55,len:30},{on:true,oct:2,pat:'0010',plen:4,vel:50},{on:true,oct:1,pace:384,vel:42}]),
 mk('Lost in fog',70,8,'D3+A3+E4 F3+C4 G3+D4+A4 A3+E4 C4+G4 Bb3+F4 G3+D4 F3+A3+E4',[[2,'p25',7],[4,'p50',1],[6,'p50',3],[8,'p25',4]],[{snd:'pad',pace:192,len:130,vel:58},{on:false},{on:true,pace:48,prob:45,pick:'rnd',len:150,vel:54},{on:true,snd:'bass',oct:-1,pick:'low',pace:192,vel:60}],{pace:192}),
 mk('Blank',112,16,'C4',[],[{},{on:false},{},{}])];
PRE[5].steps[0].n=[];


/* ---------- engine: pure, one tick at a time ---------- */
class Engine{
  constructor(get,held){this.get=get;this.h=held;this.tick=0;this.pos=-1;this.sg=1;this.cnt={};this.cyc=[0,0,0,0]}
  fire(i,d){if(this.h.det||d.r=='always')return true;const k=d.r[0],n=+d.r.slice(1),c=this.cnt;
    if(d.r=='held')return false;
    if(k=='x'){c[i]=c[i]||0;if(c[i]<n){c[i]++;return true}c[i]=0;return false}
    if(k=='n'){c[i]=(c[i]||0)+1;if(c[i]>=n){c[i]=0;return true}return false}
    return Math.random()*100<n}
  nxt(p,S){const z=S.size;if(S.dir=='r')return Math.floor(Math.random()*z);
    let d=(S.dir=='b'?-1:S.dir=='p'?this.sg:1)*(this.h.rev?-1:1);
    if(S.dir=='p'&&(p+d<0||p+d>=z)){this.sg*=-1;d=-d}
    return((p+d)%z+z)%z}
  adv(S){let q,jump=-1;const p=this.pos;
    if(p<0||p>=S.size)q=S.dir=='b'?S.size-1:0;
    else{if(this.h.hold)return -1;const d=S.steps[p].d;
      if(d&&d.to<S.size&&this.fire(p,d)){q=d.to;jump=p}
      else if(d&&d.el!=null&&d.el<S.size)q=d.el;else q=this.nxt(p,S);
      if(this.h.nudge>0){this.h.nudge--;q=this.nxt(q,S)}}
    for(let g=0;g<128&&S.steps[q].m=='skip';g++)q=this.nxt(q,S);
    this.pos=q;return jump}
  run(){const S=this.get(),t=this.tick++,out={tick:t,ev:[],moved:false,jump:-1,vt:[]};
    if(t%S.pace==0){out.jump=this.adv(S);out.moved=true}out.pos=this.pos;
    const st=S.steps[this.pos];
    S.voices.forEach((v,i)=>{if(!v.on||t%v.pace)return;const k=t/v.pace,c=k%v.plen;out.vt.push([i,c]);
      if(!st||st.m!='note'||!st.n.length||v.pat[c]!='1'||Math.random()*100>=v.prob)return;
      let n=st.n;if(v.pick=='low')n=[n[0]];else if(v.pick=='high')n=[n.at(-1)];else if(v.pick=='cyc')n=[n[this.cyc[i]++%n.length]];else if(v.pick=='rnd')n=[n[Math.floor(Math.random()*n.length)]];
      n=n.map(x=>x+v.oct*12+(this.h.lift?S.lift:0)).filter(x=>x>=0&&x<128);
      out.ev.push({i,n,vel:v.vel,ch:v.ch,snd:v.snd,off:k%2?v.pace*S.swing/100*.67:0,dur:Math.max(3,v.pace*v.len/100)})});
    return out}
}


/* ---------- MIDI file ---------- */
/* Turns what was played, from the tick from on, into a MIDI file with a track for each voice.
   A note ends by the time the same one starts again, as it does when it's played live. */
function midiFile(played,bpm,{from=0,channels=[1,2,3,4]}={}){
  const tracks=channels.map(()=>[]);
  const last=new Map;
  const notes=played.filter(e=>e.tick>=from).flatMap(e=>e.n.map(n=>({voice:e.i,n,vel:e.vel,start:Math.round(e.tick-from+e.off),dur:e.dur})))
    .sort((a,b)=>a.start-b.start);
  for(const note of notes){
    note.end=Math.max(note.start+1,Math.round(note.start+note.dur)-1);
    const key=note.voice+'|'+note.n,before=last.get(key);
    if(before)before.end=Math.max(before.start+1,Math.min(before.end,note.start));
    last.set(key,note);
  }
  for(const {voice,n,vel,start,end} of notes)tracks[voice].push([start,1,143+channels[voice],n,vel],[end,0,127+channels[voice],n,0]);
  const vl=n=>{const o=[n&127];while(n>>=7)o.unshift(n&127|128);return o},u4=n=>[n>>>24,n>>16&255,n>>8&255,n&255],ck=(id,b)=>[...id].map(c=>c.charCodeAt(0)).concat(u4(b.length),b),us=Math.round(6e7/bpm);
  const T=[ck('MTrk',[0,255,81,3,us>>16&255,us>>8&255,us&255,0,255,88,4,4,2,24,8,0,255,47,0])];
  tracks.forEach((ev,i)=>{if(!ev.length)return;ev.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);const nm=[...'Voice '+(i+1)].map(c=>c.charCodeAt(0)),b=[0,255,3,nm.length,...nm];let p=0;for(const x of ev){for(const y of vl(x[0]-p))b.push(y);b.push(x[2],x[3],x[4]);p=x[0]}b.push(0,255,47,0);T.push(ck('MTrk',b))});
  return new Uint8Array([...ck('MThd',[0,1,0,T.length,0,PPQ]),...T.flat()]);
}
// A pattern as a MIDI file, with chance rolled afresh.
const smf=(S,bars,channels)=>midiFile(roll(S,bars),S.bpm,{channels});

/* ---------- keys ---------- */

const tidy=notes=>[...new Set(notes)].sort((a,b)=>a-b);
const isInKey=(note,key)=>!key||Music.inKey(note,key.root,key.scale);

/* A step's notes in a new key, keeping their places in the scale, as the other grids do.
   From no key, each goes to the nearest note in the new one. */
function moveToKey(notes,from,to){
  if(!to)return notes;
  const {root,scale}=from||{root:to.root,scale:'chromatic'};
  return tidy(notes.map(note=>Music.mapNote(note,root,scale,to.root,to.scale)));
}

// A step's notes one step of the scale up (1) or down (-1), or a semitone with no key. A
// note outside the key goes to the next one in it. Unchanged if any would leave the range.
function stepNotes(notes,by,key){
  const moved=notes.map(note=>key?Music.stepsAbove(note,by>0&&!isInKey(note,key)?0:by,key.root,key.scale):note+by);
  return moved.every(note=>note>=0&&note<128)?tidy(moved):notes;
}

// The key a pattern sounds like, or null if it has no notes.
function guessKey(S){
  return Music.detectKey(S.steps.slice(0,S.size).flatMap((step,i)=>step.m==='note'?step.n.map(note=>({note,length:1,time:i?1:0})):[]));
}

/* ---------- notes on their way out ---------- */

/* Notes wait here until flush() reaches them. on(t) starts one and off(t) ends it. key says
   which notes are the same one on an instrument: its output, channel and pitch. */
class Outbox{
  constructor(){this.ons=[];this.held=new Map}
  add(item){this.ons.push(item)}
  // Sends everything due before a time, in order, ending notes before starting others.
  flush(until){
    this.ons.sort((a,b)=>a.t-b.t);
    for(;;){
      const next=this.ons[0];
      const due=next&&next.t<until?next.t:until;
      const ending=[...this.held.entries()].filter(([,h])=>h.end<=due&&h.end<until).sort((a,b)=>a[1].end-b[1].end);
      for(const [key,h] of ending){h.off(h.end);this.held.delete(key)}
      if(!next||next.t>=until)return;
      this.ons.shift();
      const same=this.held.get(next.key);
      if(same){same.off(Math.max(same.t,next.t-1));this.held.delete(next.key)}
      next.on(next.t);
      if(next.off)this.held.set(next.key,{t:next.t,end:next.t+next.dur,off:next.off});
    }
  }
  // Forgets the notes still waiting, and ends the ones that have started.
  clear(now){
    this.ons=[];
    for(const h of this.held.values())h.off(Math.max(now,h.t+1));
    this.held.clear();
  }
}

/* ---------- a take for the other grids ---------- */

const CLIP=10; // The grids count 960 to a quarter note.
const TRIPLETS=[16,32,64];

// What each voice plays over some bars, from the top, with chance rolled afresh.
function roll(S,bars){
  const e=new Engine(()=>S,{nudge:0}),played=[];
  for(let t=0;t<bars*BAR;t++){const o=e.run();for(const ev of o.ev)played.push({tick:t,...ev})}
  return played;
}

/* One voice's notes from a stretch of what was played, as the grids' clipboard keeps them:
   { span, triplet, notes }. from is the tick the stretch starts on. */
function take(played,voice,bars,{from=0,pace=48}={}){
  const span=bars*BAR*CLIP,notes=[];
  for(const e of played){
    if(e.i!==voice)continue;
    const time=Math.round((e.tick-from+e.off)*CLIP);
    if(e.tick<from||time>=span)continue;
    for(const n of e.n)notes.push({time,length:Math.max(1,Math.min(span-time,Math.round(e.dur*CLIP))),note:n,velocity:e.vel/127});
  }
  notes.sort((a,b)=>a.time-b.time||a.note-b.note);
  // A note ends by the time the same one starts again.
  const last=new Map;
  for(const n of notes){const p=last.get(n.note);if(p)p.length=Math.max(1,Math.min(p.length,n.time-p.time));last.set(n.note,n)}
  return{span,triplet:TRIPLETS.includes(pace),notes};
}

return{BAR,CLIP,DIRS,Engine,NN,Outbox,PACES,PICKS,PPQ,PRE,RULES,SCALES,SHORT,SOUNDS,clamp,cleanBpm,guessKey,isInKey,midiFile,moveToKey,nname,norm,roll,smf,stepNotes,take};
})();

if(typeof module!=='undefined')module.exports=Detour;
