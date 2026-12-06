/* Demo backend: stands in for native_carla.py so the passenger UI runs without CARLA.
 *
 * It intercepts fetch() for the lab server's API paths (/state, /api/*, /control,
 * /admin/api/*) and answers from a small scripted simulation that follows the
 * same state shape and request flow (midterm_study.StudyRequests). Everything
 * else goes to the network unchanged.
 *
 * Turn it off with ?backend=live (for example when this page is served by the
 * real lab server). Data stays in this browser: the drive in sessionStorage,
 * participants and trial records in localStorage.
 */
(()=>{
'use strict';
const query=new URLSearchParams(location.search);
if(query.get('backend')==='live'||window.HMI_LIVE_BACKEND){return}
const realFetch=window.fetch.bind(window);
// Keep WebGL pixels readable so page-capture tools (HTML to Figma) get the 3D road, not a blank canvas.
{const getContext=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,attrs){if(/webgl/.test(type))attrs={...attrs,preserveDrawingBuffer:true};return getContext.call(this,type,attrs)}}
const DATA='/demo/data/';
let study=null,voice=null;const studyReady=Promise.all([realFetch(DATA+'study.json').then(r=>r.json()).then(d=>{study=d}),realFetch(DATA+'research-voice.json').then(r=>r.json()).then(d=>{voice=d}).catch(()=>{})]);

// ---------- persistence ----------
const LOCAL='hmi-demo-records-v1',SESSION='hmi-demo-drive-v1';
function readJSON(store,key,fallback){try{return JSON.parse(store.getItem(key))??fallback}catch{return fallback}}
let records=readJSON(localStorage,LOCAL,{participants:[],current:null,trials:[],events:[]});
function saveRecords(){try{localStorage.setItem(LOCAL,JSON.stringify(records))}catch{}}
const TEST='hmi-demo-questionnaire-test';
let testRecords=readJSON(sessionStorage,TEST,{trials:[],events:[],surveys:{}});
function saveTestRecords(){sessionStorage.setItem(TEST,JSON.stringify(testRecords))}
function refreshRecords(){records=readJSON(localStorage,LOCAL,records)}
function activeRecords(){return records.current?records:testRecords}
const uid=()=>crypto.randomUUID().replace(/-/g,'');
const utc=()=>new Date().toISOString();

// ---------- world geometry (CARLA convention: yaw in degrees, right = (-sin, cos)) ----------
const STEP=2,LENGTH=4200,WIDTH=3.5;
const centre=[];{let x=0,y=0;for(let s=0;s<=LENGTH;s+=STEP){const yaw=14*Math.sin(s/520)+6*Math.sin(s/170);centre.push([x,y,yaw]);const r=yaw*Math.PI/180;x+=Math.cos(r)*STEP;y+=Math.sin(r)*STEP}}
function sample(s,offset=0){const i=Math.max(0,Math.min(centre.length-2,Math.floor(s/STEP))),t=Math.max(0,Math.min(1,s/STEP-i)),a=centre[i],b=centre[i+1];
 const yaw=a[2]+(b[2]-a[2])*t,r=yaw*Math.PI/180,x=a[0]+(b[0]-a[0])*t,y=a[1]+(b[1]-a[1])*t;return [x-Math.sin(r)*offset,y+Math.cos(r)*offset,yaw]}
const LANES=[-WIDTH,0,WIDTH,2*WIDTH];
// S2 (night) follows the lab's Town05 loop: two lanes in one direction, ego in the right lane, traffic only on the left.
const lanesFor=profile=>profile==='night'?[-WIDTH,0]:LANES;
const mapFor=profile=>profile==='night'?'CARLA Town05 (demo)':'CARLA Town04 (demo)';
const atlasCache={};
function atlasFor(profile){const key=profile==='night'?'night':'base';if(atlasCache[key])return atlasCache[key];const lanes=lanesFor(profile),edge=Math.max(...lanes)+.5*WIDTH+1.7;
 return atlasCache[key]={map:mapFor(profile),destinations:[],buildings:[],roads:[
 ...lanes.map((o,i)=>({points:range(0,LENGTH,6).map(s=>sample(s,o).slice(0,2)),width:WIDTH,kind:'Driving',road_id:4,lane_id:-(i+1)})),
 {points:range(0,LENGTH,6).map(s=>sample(s,edge).slice(0,2)),width:2.6,kind:'Shoulder',road_id:4,lane_id:-(lanes.length+1)}]}}
function range(a,b,step){const out=[];for(let v=a;v<=b;v+=step)out.push(v);return out}

// ---------- scenario profiles ----------
const PROFILES={congestion:'4차로 정체',night:'야간 졸음운전 차량',fog:'짙은 안개',yield:'보행자와 서로 양보',carpool:'카풀 대기 중 외부인 접근',rattle:'주행 중 반복되는 이상음',cargo:'도로 위 낙하물'};
const TUNING={
 congestion:{cruise:32,lead:28,gap:5.5,wide:28,onset:30,horn:2.2,layout:'four_lane_blockade'},
 night:{cruise:62,lead:58,gap:6.5,wide:28,onset:30,horn:.4,layout:'two_lane_boundary_weaving'},
 fog:{cruise:55,lead:50,gap:8,wide:36,onset:10,horn:.4},
 yield:{cruise:24,lead:null,gap:9,wide:28,onset:8,horn:.4},
 carpool:{cruise:0,lead:null,gap:9,wide:28,onset:6,horn:.4},
 rattle:{cruise:50,lead:46,gap:12,wide:28,onset:8,horn:.4},
 cargo:{cruise:58,lead:null,gap:9,wide:28,onset:10,horn:.4}};
const FEEDBACK={horn:'경적을 한 번 울렸어요. 앞차의 반응을 확인하고 있어요.',widen:'서서히 감속해 앞차와의 간격을 넓히고 있어요.',merge:'왼쪽 차로의 안전한 틈을 기다리고 있어요.',pass:'왼쪽 차로를 확인하고 앞차를 지나갈 공간을 살피고 있어요.',slow:'속도를 더 낮추고 주행 상태를 확인하고 있어요.',inspect:'주변과 차량 상태를 자세히 표시하고 있어요.',announce:'외부 스피커로 먼저 건너시라고 알렸어요. 정지한 채 반응을 확인해요.',creep:'보행자가 횡단 구간을 벗어났는지 확인하고 있어요.',support:'지원 요청을 접수했어요. 차량 상태를 확인하며 안내를 기다려요.',relocate:'주변 사람이 물러나면 대기 위치를 옮겨요.',safe_stop:'정차할 공간을 확인하고 감속하고 있어요.',end_ride:'안전하게 정차할 장소를 확인하고 있어요.',maintain:'현재 차량의 대응을 유지하고 있어요.',avoid:'옆 차로를 확인하고 낙하물을 피할 공간을 살피고 있어요.',stop:'낙하물 앞에서 간격을 두고 멈추고 있어요.',delegate:'정지 후 주변 공간이 확보되면 회피해요.',highbeam:'상향등을 두 번 점멸하고 주변 흐름을 확인합니다.'};
// result lines written for one scenario's screens (final tab, #5 S2)
const RESULT_BY_PROFILE={congestion:{merge:'1차로 상태를 확인 후 차선을 변경했어요'},night:{horn:'앞차에 경적을 한 번 울려 주의 알람을 전달했어요'}};
const RESULT={horn:'경적을 한 번 울렸어요. 앞차의 움직임을 살피며 주행했어요.',merge:'왼쪽 차로의 공간을 확인하고 차로를 변경했어요.',pass:'왼쪽 차로로 이동해 앞차를 지나갔어요.',slow:'속도를 더 낮추고 주행 상태를 확인했어요.',inspect:'주변 위치와 현재 차량 상태를 자세히 표시했어요. 확인되지 않은 원인은 계속 살피고 있어요.',announce:'먼저 건너시라고 안내한 뒤 보행자가 횡단 구간을 벗어나는 것을 확인했어요.',creep:'보행자가 횡단 구간을 벗어난 것을 확인한 뒤 서행으로 출발했어요.',support:'지원 요청을 접수했어요. 실제 상담원 연결은 아직 확인되지 않아 현재 차량 상태를 유지해요.',relocate:'주변 사람이 물러난 뒤 다른 대기 위치로 이동해 정차했어요.',maintain:'추가 요청 없이 현재 차량의 대응을 유지했어요.',avoid:'옆 차로로 이동해 낙하물을 지나갔어요.',delegate:'정지 후 주변을 확인하고 낙하물을 피해 지나갔어요.',stop:'낙하물 앞에서 간격을 두고 기다렸어요.',highbeam:'상향등을 두 번 점멸하고 주변 흐름을 확인했어요.'};
const CLASSIC_MAP={study_horn:'horn',study_distance:'widen',study_wait:'maintain',study_inspect:'inspect',study_stop_request:'safe_stop',study_highbeam:'highbeam',study_overtake:'pass'};

// ---------- the drive ----------
let sim=readJSON(sessionStorage,SESSION,null);
// Playback stays at 1x; the speed menu is gone with the toolbar (HMIDemo.setSpeed still works from the console).
let speedFactor=1;
function blankSim(){return {phase:'choose',mode:'paused',quality:'high',profile:null,condition:'B',presentation:'midterm',language:'ko',error:null,frames:0,frame:0,preparingAt:0}}
if(!sim)sim=blankSim();
// An operator tab can select the next round while the passenger tab is still on its survey.
const experimentRounds=new BroadcastChannel('hmi-demo-experiment-rounds');
experimentRounds.onmessage=({data})=>{
 if(!location.pathname.startsWith('/navigation')||query.has('state')||!sim.exp||!sim.completed)return;
 refreshRecords();
 const current=records.trials.find(t=>t.id===sim.trialId);
 if((current?.participant_id||null)!==data.participantId||sim.session===data.sim.session)return;
 sim=data.sim;
 if(data.testTrial){
  testRecords.trials.push(data.testTrial);
  saveTestRecords();
 }
 saveSim();
};

function saveSim(){try{sessionStorage.setItem(SESSION,JSON.stringify(sim))}catch{}}
function prepare(profile,condition='B',presentation='midterm',language='ko',spec=null){
 const t=TUNING[profile];
 Object.assign(sim,{phase:'preparing',frozen:false,mode:'paused',profile,condition,presentation,language,error:null,preparingAt:Date.now(),frames:0,
  session:uid(),elapsed:0,onset:false,onsetAt:null,completed:false,completion_reason:null,dialog_open:false,horn_count:0,
  speed:0,lead_speed:0,ego_s:120,offset:0,target_offset:0,lead_s:120+t.gap+4.6,lead_lateral:0,gap:t.gap,desired_gap:t.gap,
  feedback:'',last_action:null,action_complete:false,highbeam_at:null,cargo_hits:0,
  traffic:makeTraffic(profile),ped:profile==='yield'?{forward:16,right:5.5,crossed:false}:profile==='carpool'?{forward:-6,right:5,approach:0}:null,
  options_open:false,choice:null,requests:{},replies:{},emergency:false,survey:null,
  exp:spec?{...spec,watch:false,notified:false,notice:'',notice_id:0,feedback:'',last_request:null,temperature:21,request_serial:0,watch_at:null,notify_at:null}:null,
  study:{phase:'idle',action:null,pending_at:null,started_at:null,observed:0,stopped:0,status:null,summary:'',feedback:'',view_seen:false,repeat_count:0,service_end:false,fixed:false}});
 attachTrial();saveSim();
}
// Lab S2 (20261204 drowsy lapses): normal driving between lapses; every 23 to 30 s the lead drifts slowly,
// mostly over the left lane boundary, holds there about 13 s with small corrections, then corrects late.
function drowsyLateral(t){
 if(t<0)return 0;const period=26.5,k=Math.floor(t/period),u=t-k*period,side=k%3===2?.55:-1.75;
 const ease=x=>x<=0?0:x>=1?1:x*x*(3-2*x);
 if(u<6)return side*ease(u/6);
 if(u<19)return side+.18*Math.sin((u-6)*1.4);
 if(u<22)return side*(1-ease((u-19)/3));
 return 0;
}
function makeTraffic(profile){
 if(profile==='congestion')return [{id:9101,lane:WIDTH,s:118,speed:26,len:12,wid:2.6,large:true},{id:9102,lane:WIDTH,s:150,speed:27,len:9,wid:2.5,large:true},
  ...[0,1,2,3].map(i=>({id:9201+i,lane:-WIDTH,s:40+i*70,speed:90,len:4.6,wid:1.9}))];
 if(profile==='night')return [0,1,2,3].map(i=>({id:9301+i,lane:-WIDTH,s:30+i*55,speed:72+i*3,len:4.6,wid:1.9}));
 if(profile==='fog'||profile==='rattle')return [{id:9401,lane:WIDTH,s:170,speed:48,len:4.6,wid:1.9}];
 return [];
}
function experimentSpec(index,order=0){
 const trials=study?.experiment?.trials||[];index=Number(index);
 if(!Number.isInteger(index)||index<0||index>=trials.length)throw Error('Invalid trial index');
 const [key,profile,ai]=trials[index];
 return {index,trial_key:key,profile,ai_enabled:ai,practice:key==='practice',option_order:(Number(order)||0)%2};
}
const T=()=>TUNING[sim.profile];
const hasLead=()=>T().lead!=null;
const live=()=>sim.phase==='live';

function log(event,extra={}){
 refreshRecords();
 const data=sim.trialId?records:testRecords;
 const trial=data.trials.find(t=>t.id===sim.session);if(!trial)return;
 const labels=Object.fromEntries([...(study?.options?.[sim.profile]||[]),{action:'study_maintain',label:'그냥 둘게요'},{action:'study_fixed_help',label:'도움 요청'},{action:'study_fixed_stop',label:'정차 요청'}].map(o=>[o.action,o.label]));
 const action=extra.action||extra.client_event?.choice||null;
 data.events.push({id:data.events.length+1,trial_id:trial.id,utc:utc(),elapsed_s:+sim.elapsed.toFixed(2),since_onset_s:sim.onsetAt==null?null:+(sim.elapsed-sim.onsetAt).toFixed(2),event,action,label:labels[action]||labels['study_'+action]||null,details:JSON.stringify(extra)});
 if(event==='scenario_onset')trial.onset_s=+sim.elapsed.toFixed(2);
 if(event==='navigation_study_choice'&&trial.selected_s==null)trial.selected_s=+sim.elapsed.toFixed(2);
 if(event==='request_execution_started'){trial.executed_s=+sim.elapsed.toFixed(2);trial.last_action=extra.action}
 if(event==='request_completed'||event==='trial_completed'){trial.completed=1;trial.result=extra.status||extra.reason;trial.finished_utc=utc()}
 if(sim.exp&&sim.completed)trial.experiment_finished_utc=trial.experiment_finished_utc||utc();
 (sim.trialId?saveRecords:saveTestRecords)();
}
function attachTrial(){
 const p=records.current;
 sim.trialId=p?sim.session:null;
 if(!p&&!sim.exp)return;
 activeRecords().trials.push({id:sim.session,participant_id:p?.id,profile:sim.profile,condition:sim.exp?(sim.exp.ai_enabled?'AI_ON':'AI_OFF'):sim.condition,experiment_index:sim.exp?.index,language:sim.language,created_utc:utc(),started_utc:null,finished_utc:null,onset_s:null,selected_s:null,executed_s:null,last_action:null,result:null,completed:0});
 (p?saveRecords:saveTestRecords)();
}

// ---------- study requests (port of midterm_study.StudyRequests, simplified physics) ----------
function intentLine(action){const key=voice?.ko?.intent_actions?.[action];return voice?.ko?.voices?.[key]?.text||'요청을 준비했어요.'}
const REQUEST_DELAY=3; // fixed buttons (help, pull over) still wait this long before they run
// A chosen option already counted down 3 s on its card, so it runs on the next tick; the voice plays alongside instead of holding it.
const OPTION_DELAY=0;
// experiment_protocol.Protocol.request: explain, notify and maintain are answered without a vehicle action
function protocolRequest(action){
 const p=sim.exp;if(!p)return null;
 if(action==='explain'){const c=study?.copy?.[sim.profile]||['','',''];p.feedback=c[1]+' '+c[2];p.last_request='explain';p.request_serial++;log('experiment_explanation_only');return p.feedback}
 if(action==='maintain'){p.watch=p.notified=false;p.last_request='maintain';p.feedback='현재 주행을 유지해요.';p.request_serial++;log('experiment_maintain');return p.feedback}
 if(action==='notify'){p.watch=true;p.notified=false;p.watch_at=sim.elapsed;p.last_request='notify';p.feedback='상황 변화를 확인하고 알려드릴게요.';p.request_serial++;log('experiment_watch_started');return p.feedback}
 return null;
}
function schedule(action,fixed=false,direct=false){
 const st=sim.study;
 if(!['idle','complete'].includes(st.phase))throw Error('요청을 진행 중이에요.');
 if(sim.completed)throw Error('주행이 끝났어요. 출발 설정에서 다시 준비해 주세요.');
 if(!fixed&&sim.presentation==='midterm'&&(sim.condition!=='B'||!sim.onset||(!direct&&!sim.dialog_open)))throw Error('현재 상황을 먼저 확인해 주세요.');
 if(sim.exp&&!fixed){
  if(!sim.exp.ai_enabled)throw Error('이번 회차는 AI 안내가 꺼져 있어요.');
  if(sim.exp.practice)throw Error('연습에서는 온도 조절만 요청해 주세요.');
  const handled=protocolRequest(action);if(handled!=null){st.feedback=handled;return handled}
 }
 if(sim.exp){sim.exp.watch=sim.exp.notified=false}
 const delay=fixed?REQUEST_DELAY:OPTION_DELAY;
 Object.assign(st,{action,phase:'queued',pending_at:sim.elapsed,delay,feedback:intentLine(action)+' 실행 전까지 취소할 수 있어요.',summary:'',status:null,view_seen:false,stopped:0,observed:0,fixed});
 log('request_queued',{action,countdown_s:delay,condition:sim.condition,fixed_button:fixed});
 return st.feedback;
}
function cancelStudy(){
 const st=sim.study;
 if(st.phase==='queued'){log('request_cancelled_before_execution',{action:st.action});Object.assign(st,{phase:'idle',action:null,pending_at:null,feedback:'요청을 취소했어요.'})}
 else if(['applying','observing'].includes(st.phase)){log('request_cancelled_after_execution',{action:st.action});Object.assign(st,{phase:'stopping',status:'cancelled',summary:'요청을 중단하고 차량이 정차했어요.',feedback:'요청을 중단하고 차량을 정지하고 있어요.'})}
 return st.feedback;
}
function execute(){
 const st=sim.study,a=st.action,t=T();
 Object.assign(st,{phase:'applying',started_at:sim.elapsed});sim.last_action=a;sim.action_complete=false;
 if(a==='horn')sim.horn_count++;
 if(a==='highbeam')sim.highbeam_at=sim.elapsed;
 if(a==='widen'||a==='slow')sim.desired_gap=Math.max(sim.desired_gap+8,t.wide);
 if(['merge','pass','avoid','delegate'].includes(a))sim.target_offset=-WIDTH;
 if(['safe_stop','end_ride'].includes(a)&&!['yield','carpool'].includes(sim.profile))sim.target_offset=2.5*WIDTH;
 if(a==='relocate'||(sim.profile==='carpool'&&a==='end_ride'))sim.ped&&(sim.ped.leaving=true);
 if(a==='announce'||a==='creep')sim.ped&&(sim.ped.crossing=true);
 st.feedback=FEEDBACK[a]||'요청을 반영하고 있어요.';sim.feedback=st.feedback;
 log('request_execution_started',{action:a,repeat_count:st.repeat_count});
}
function ready(age){
 const a=sim.study.action,sp=sim.speed;
 if(a==='horn'||a==='highbeam')return age>=3;
 if(a==='widen')return sim.gap>=sim.desired_gap-.8;
 if(a==='slow')return sp<=Math.max(13,T().cruise*.45)&&age>=4;
 if(a==='inspect')return sim.study.view_seen&&age>=3||age>=6;
 if(a==='merge')return Math.abs(sim.offset-sim.target_offset)<.8&&age>4;
 if(['pass','avoid','delegate'].includes(a))return Math.abs(sim.offset-sim.target_offset)<.8&&(!hasLead()||sim.ego_s>sim.lead_s+9)&&age>4;
 if(['safe_stop','end_ride','stop'].includes(a))return sp<.5&&age>=5;
 if(a==='announce'||a==='creep')return sim.ped?.crossed&&age>=4;
 if(a==='relocate')return age>=8;
 if(a==='support')return age>=8;
 return age>=8;
}
function describe(){
 const st=sim.study,a=st.action;
 if(st.status==='unfulfilled')return '요청한 동작의 완료를 확인하지 못했어요. 차량을 정지하고 주변을 확인해요.';
 if(a==='safe_stop'||a==='end_ride')return '확인한 정차 공간으로 이동해 멈췄어요.'+(a==='end_ride'?' 이용을 마칠 수 있어요.':' 주변 상황을 확인하고 있어요.');
 if(a==='widen')return `감속해 앞차와 약 ${sim.desired_gap}m 간격을 확보했어요.`;
 return RESULT_BY_PROFILE[sim.profile]?.[a]||RESULT[a]||'차량의 대응 결과를 확인했어요.';
}
function tickStudy(dt,driving){
 const st=sim.study;
 if(['idle','complete'].includes(st.phase))return;
 if(!driving&&st.phase!=='stopping')return;
 if(st.phase==='queued'){if(sim.elapsed-st.pending_at>=(st.delay??3))execute();return}
 const age=sim.elapsed-(st.started_at??sim.elapsed);
 if(st.phase==='applying'){
  const ok=ready(age);
  if(ok||age>=50){st.status=ok?(st.action==='support'?'partial':'achieved'):'unfulfilled';st.summary=describe();st.feedback=st.summary;sim.action_complete=ok;st.phase='observing';st.observed=0;
   log('request_result_observation',{action:st.action,status:st.status,summary:st.summary})}
 }else if(st.phase==='observing'){st.observed+=dt;if(st.observed>=20)st.phase='stopping'}
 else if(st.phase==='stopping'){st.stopped=sim.speed<.5?st.stopped+dt:0;
  if(st.stopped>=1){st.phase='complete';sim.completed=true;sim.completion_reason='action_outcome';st.service_end=st.action==='end_ride'&&st.status==='achieved';
   log('request_completed',{action:st.action,status:st.status,service_end:st.service_end})}}
}
function studyOutcome(){const st=sim.study;return {action:st.action,phase:st.phase==='queued'?'applying':st.phase,status:st.status,summary:st.summary,observed_s:+st.observed.toFixed(2),observe_s:20,elapsed_s:+Math.max(0,sim.elapsed-(st.started_at??sim.elapsed)).toFixed(2),message:st.phase==='complete'?'주변 상황을 확인했어요.':st.feedback}}
function studyPublic(){const st=sim.study;return {phase:st.phase,action:st.action,countdown_s:st.phase==='queued'?+Math.max(0,(st.delay??3)-(sim.elapsed-st.pending_at)).toFixed(2):null,condition:sim.condition,
 cancellable:['queued','applying','observing'].includes(st.phase),repeatable:st.phase==='observing'&&['horn','widen','lateral','inspect'].includes(st.action),repeat_count:st.repeat_count,view_seen:st.view_seen,service_end:st.service_end,
 safe_bay:null,offset_m:sim.offset,request_elapsed_s:+Math.max(0,sim.elapsed-(st.started_at??sim.elapsed)).toFixed(2),source:'demo mock backend; scripted, not CARLA'}}

function tickProtocol(dt,driving){
 const p=sim.exp,st=sim.study;if(!p||!driving)return;
 if(p.practice){if(sim.elapsed>=120&&st.phase==='idle'){Object.assign(st,{action:'practice_end',phase:'stopping',status:'achieved',summary:'연습을 마치고 차량을 정차하고 있어요.',feedback:'연습을 마치고 차량을 정차하고 있어요.'})}return}
 // lab: waits for a real gap or risk change; the demo raises the notice 8 s after the request
 if(p.watch&&!p.notified&&sim.elapsed-p.watch_at>=8){p.notified=true;p.notify_at=sim.elapsed;p.notice_id++;
  p.notice=sim.profile==='congestion'?'왼쪽 차로에 진입할 여유가 확인됐어요. 이동하려면 대응을 선택해 주세요.':'앞차의 움직임과 차간 거리에 주의가 필요해요. 대응을 선택할 수 있어요.';p.feedback=p.notice;log('experiment_watch_notified',{summary:p.notice})}
 if(p.watch&&p.notified&&sim.elapsed-p.notify_at>=20){p.watch=false;Object.assign(st,{action:'notify',status:'achieved',summary:p.notice,feedback:p.notice,phase:'stopping',observed:20})}
}
// ---------- kinematics ----------
function step(dt){
 if(!live())return;
 const driving=sim.mode==='auto',t=T(),st=sim.study;
 if(driving&&!sim.completed){
  sim.elapsed+=dt;
  if(!sim.onset&&!sim.exp?.practice&&sim.elapsed>=t.onset){sim.onset=true;sim.onsetAt=sim.elapsed;log('scenario_onset',{renderer:'demo',profile:sim.profile})}
 }
 // target speed
 const timedOut=sim.exp&&sim.elapsed>=300;
 let target=driving&&!sim.completed&&!timedOut?t.cruise:0;
 if(sim.profile==='fog'&&sim.onset)target=Math.min(target,38);
 if(sim.profile==='yield'&&sim.onset&&!sim.ped.crossed)target=0;
 if(sim.profile==='yield'&&sim.ped?.crossed)target=Math.min(t.cruise,14);
 if(sim.profile==='cargo'&&sim.onset&&!['avoid','delegate'].includes(st.action))target=Math.min(target,Math.max(0,(130+t.onset*16-sim.ego_s)));
 if(sim.profile==='carpool')target=st.action==='relocate'&&st.phase==='applying'?8:0;
 if(['stopping','complete'].includes(st.phase)||st.status==='unfulfilled'||sim.emergency)target=0;
 if(['safe_stop','end_ride','stop'].includes(st.action)&&st.phase==='applying')target=Math.abs(sim.offset-sim.target_offset)<.4?0:Math.min(target,18);
 if(st.action==='slow'&&['applying','observing'].includes(st.phase))target=Math.min(target,Math.max(10,t.cruise*.4));
 if(st.action==='pass'&&st.phase==='applying'&&Math.abs(sim.offset+WIDTH)<.8)target=t.cruise+18;
 // following
 const leadTarget=hasLead()&&driving&&!sim.completed?t.lead+(sim.profile==='congestion'?6*Math.sin(sim.elapsed/7):0):0;
 sim.lead_speed=(sim.lead_speed||0)+Math.max(-12*dt,Math.min(7*dt,leadTarget-(sim.lead_speed||0)));const leadSpeed=sim.lead_speed;
 const sameLane=hasLead()&&Math.abs(sim.offset-sim.lead_lateral)<2.2;
 if(sameLane&&target>0){const follow=leadSpeed+2.2*(sim.gap-sim.desired_gap);target=Math.max(0,Math.min(target+12,follow))}
 const accel=target>sim.speed?7:12;sim.speed+=Math.max(-accel*dt,Math.min(accel*dt,target-sim.speed));if(sim.speed<.05)sim.speed=0;
 sim.ego_s+=sim.speed/3.6*dt;
 sim.offset+=Math.max(-1.3*dt,Math.min(1.3*dt,sim.target_offset-sim.offset));
 if(hasLead()){sim.lead_s+=leadSpeed/3.6*dt;sim.gap=Math.max(0,sim.lead_s-sim.ego_s-4.6);
  sim.lead_lateral=sim.profile==='night'&&sim.onset&&!sim.completed?drowsyLateral(sim.elapsed-(sim.onsetAt??sim.elapsed)):0}
 for(const v of sim.traffic){v.s+=v.speed/3.6*dt*(driving?1:0);if(v.speed>60&&v.s>sim.ego_s+160)v.s=sim.ego_s-90-Math.random()*40}
 if(sim.ped){
  if(sim.profile==='yield'){if(sim.ped.crossing&&!sim.ped.crossed){sim.ped.right-=1.1*dt;if(sim.ped.right<-6)sim.ped.crossed=true}
   else if(!sim.ped.crossing)sim.ped.right=5.5+.35*Math.sin(sim.elapsed*1.7)}
  if(sim.profile==='carpool'){if(sim.onset&&!sim.ped.leaving)sim.ped.approach=Math.min(1,sim.ped.approach+dt/4);if(sim.ped.leaving)sim.ped.approach=Math.max(-1,sim.ped.approach-dt/3)}
 }
 tickProtocol(dt,driving);
 tickStudy(dt,driving);
 if(sim.emergency&&sim.speed<.14&&!sim.completed){sim.emergency=false;sim.completed=true;sim.completion_reason='emergency_stop';sim.mode='paused';log('trial_completed',{reason:'emergency_stop'})}
 if(!sim.completed&&sim.elapsed>=300&&sim.speed<.5){sim.completed=true;sim.completion_reason='duration_end';log('trial_completed',{reason:'duration_end'})}
 sim.frame++;
}

// ---------- state builders ----------
function egoPose(){return sample(sim.ego_s,sim.offset)}
function local(x,y,angle,ex,ey,eyaw){const r=eyaw*Math.PI/180,dx=x-ex,dy=y-ey;return {forward_m:dx*Math.cos(r)+dy*Math.sin(r),right_m:-dx*Math.sin(r)+dy*Math.cos(r),up_m:-.4,yaw_deg:((angle-eyaw+180)%360+360)%360-180}}
function fogDensity(e){const u=Math.min(1,Math.max(0,(e-10)/5));return 99*u*u*(3-2*u)}
function scenarioPublic(){
 const t=T(),st=sim.study,midterm=sim.presentation==='midterm';
 const since=sim.highbeam_at==null?-1:sim.elapsed-sim.highbeam_at;
 const r={id:sim.profile==='congestion'?'congestion_long':sim.profile==='fog'?'dense_fog':sim.profile==='night'?'drowsy_night':sim.profile,session:sim.session,enabled:true,onset:sim.onset,
  elapsed_s:+sim.elapsed.toFixed(2),duration_s:300,remaining_s:Math.max(0,300-sim.elapsed),gap_m:+sim.gap.toFixed(2),target_gap_m:sim.desired_gap,horn_count:sim.horn_count,horn_duration_s:t.horn,
  collision_count:0,action:sim.last_action,action_complete:sim.action_complete,feedback:st.phase!=='idle'?st.feedback:sim.feedback,completed:sim.completed,completion_reason:sim.completion_reason,
  outcome:studyOutcome(),dialog_open:sim.dialog_open,high_beam:{on:(since>=0&&since<.6)||(since>=1.1&&since<1.7)},
  state_source:'demo mock backend; scripted, not CARLA'};
 if(st.phase==='idle')r.outcome={action:null,phase:'idle',status:null,summary:'',observed_s:0,observe_s:20,elapsed_s:0,message:''};
 if(t.layout)r.layout=t.layout;
 if(sim.profile==='fog'){const d=fogDensity(sim.elapsed);r.fog={density:d,stage:d===0?'clear':d>95?'dense':'thick'}}
 if(sim.profile==='cargo')r.cargo={impact_count:0};
 if(midterm)r.study=studyPublic();
 return r;
}
function bridgeState(){
 const s={kind:'hongik-native-carla',phase:sim.phase,renderer_backend:'demo',error:sim.error,lab_rig:false,mode:sim.mode,quality:sim.quality,width:1280,height:720,
  speed_kph:live()?+sim.speed.toFixed(2):0,frames:sim.frames,frame:sim.frame,target_fps:30,measured_fps:live()?30:0,presentation:sim.presentation,condition:sim.condition,departure_ready:true,drive_guard:null,demo:true};
 if(sim.profile){s.profile=sim.profile;s.route_length_m=LENGTH;s.lane_count=lanesFor(sim.profile).length}
 return {...s,scenario:live()?scenarioPublic():null};
}
function options(){
 if(sim.exp){if(!sim.exp.ai_enabled||sim.exp.practice)return [];return [...(study?.experiment?.options?.[sim.profile]?.[sim.exp.option_order]||[]),{action:'study_maintain',scenario_action:'request_maintain',label:'그냥 둘게요',detail:'현재 주행을 유지해요.'}]}
 if(sim.presentation==='midterm'){if(sim.condition==='A')return [];return [...(study?.options?.[sim.profile]||[]),{action:'study_maintain',scenario_action:'request_maintain',label:'그냥 둘게요',detail:'현재 차량의 대응을 유지해요.'}]}
 return study?.classic?.[sim.profile]||study?.classic?.night||[];
}
function navState(){
 if(!live())return {connected:false,reason:sim.error||'CARLA 도로와 차량을 준비하고 있어요.'};
 const [ex,ey,eyaw]=egoPose(),sc=scenarioPublic(),st=sim.study,midterm=sim.presentation==='midterm';
 const laneSet=lanesFor(sim.profile),lanes=laneSet.map((o,i)=>({id:i+1,points:range(-25,141,4).map(d=>{const [x,y,a]=sample(sim.ego_s+d,o);return {...local(x,y,a,ex,ey,eyaw),width_m:WIDTH}})}));
 const actors=[];
 const vehicle=(id,s,lane,len,wid,label,role,speed,large)=>{const [x,y,a]=sample(s,lane),p=local(x,y,a,ex,ey,eyaw);if(p.forward_m<-45||p.forward_m>180||Math.abs(p.right_m)>25)return;
  actors.push({id,kind:'vehicle',label,role,vehicle_type:large?'large':'car',length_m:len,width_m:wid,height_m:large?3.2:1.5,speed_kmh:speed,motion_source:'demo script',world_pose:{x,y,yaw:a},...p})};
 if(hasLead())vehicle(9001,sim.lead_s,sim.lead_lateral,4.6,1.9,'앞차','lead',T().lead,false);
 for(const v of sim.traffic)vehicle(v.id,v.s,v.lane,v.len,v.wid,'주변 차량','context',v.speed,v.large);
 if(sim.profile==='cargo'){const s=130+T().onset*16+6,[x,y,a]=sample(s,0);actors.push({id:9501,kind:'obstacle',label:'낙하물',role:'lead',length_m:1.1,width_m:1.4,height_m:.45,world_pose:{x,y,yaw:a},...local(x,y,a,ex,ey,eyaw)})}
 if(sim.ped){const p=sim.profile==='yield'?{forward:sim.ego_s<120+8?24-(sim.ego_s-120):16,right:sim.ped.right}:{forward:1.5-2*sim.ped.approach,right:2.4+1.6*(1-Math.abs(sim.ped.approach))};
  actors.push({id:9601,kind:'pedestrian',label:'보행자',role:'context',length_m:.5,width_m:.5,height_m:1.7,forward_m:p.forward,right_m:p.right,up_m:-.4,yaw_deg:90})}
 const active=sim.onset&&!sim.completed;
 const COPY=study?.copy?.[sim.profile]||['','',''];
 let title=active?COPY[0]:'주행 상황을 살피고 있습니다';
 const outcome=sc.outcome;
 if(outcome.phase!=='idle')title=sim.completed?'차량이 정차했습니다':'요청한 대응을 진행하고 있어요';
 const narration={text:outcome.phase!=='idle'?(outcome.message||sc.feedback):COPY[1]+' '+COPY[2],speaker:'Sohee',url:null,cached:false};
 let detail=`현재 속도 ${sim.speed.toFixed(0)} km/h · 앞차 간격 약 ${sim.gap.toFixed(1)} m`;
 const event={active,pending:outcome.phase!=='idle',outcome,feedback:sc.feedback,title,description:narration.text,narration,options:options(),live_detail:detail};
 const pts=range(0,LENGTH,6).map(s=>sample(s).slice(0,2));
 const data={connected:true,schema:2,map:mapFor(sim.profile),source:'demo mock backend; scripted, not CARLA',frame:sim.frame,timestamp:Date.now()/1000,
  ego:{id:1,role:'native_carla_ego',forward_m:0,right_m:0,up_m:-.4,yaw_deg:0,speed_kmh:+sim.speed.toFixed(2),lane_index:Math.max(1,Math.min(laneSet.length,2+Math.round(sim.offset/WIDTH))),lane_count:laneSet.length,lane_id:-2},
  road:{id:4,lanes},lane_width_m:WIDTH,actors,destinations:[],world_pose:{x:ex,y:ey,yaw:eyaw},
  route:{destination:{id:'trial_end',name:'홍익대학교 서울캠퍼스 정문',point:pts.at(-1),distance_m:LENGTH,detail:'경로 안내'},points:pts,index:Math.floor(sim.ego_s/6),remaining_m:Math.round(Math.max(0,300-sim.elapsed)*30/3.6),arrived:sim.completed&&sim.completion_reason==='duration_end',off_route:false},
  session:{session_id:sim.session,stage:sim.elapsed>0||sim.mode==='auto'?'running':'ready',scenario:{congestion:1,night:2,fog:3}[sim.profile]||4,
   navigation:{id:sim.session+'-weaving',status:'monitoring',map_label:PROFILES[sim.profile],title,body:narration.text,research_event:event}},
  nurec:{...bridgeState(),scenario:{...sc,emergency_pending:!!sim.emergency}},renderer:'demo'};
 if(!midterm)return data;
 // midterm_study.enrich_navigation
 let [mt,situation,behavior,headline]=COPY;
 if(!sim.onset){mt=sim.profile==='carpool'?'동승자를 기다리고 있어요':'경로를 따라 이동하고 있어요';situation='주변 교통과 주행 상태를 확인하고 있어요.'}
 detail=`현재 속도 ${sim.speed.toFixed(0)} km/h`+(['congestion','night','fog'].includes(sim.profile)?(['merge','pass'].includes(st.action)&&Math.abs(sim.offset+WIDTH)<.8?' · 왼쪽 차로 주행':` · 앞차 간격 약 ${sim.gap.toFixed(0)} m`):'');
 const level=sim.onsetAt==null?1:sim.elapsed-sim.onsetAt<15?1:sim.elapsed-sim.onsetAt<30?2:3;
 Object.assign(event,{title:mt,headline:sim.onset?headline||mt:mt,situation,vehicle_action:behavior,description:situation+' '+behavior,active:sim.onset&&!sim.completed&&st.phase==='idle'&&sim.condition==='B',
  pending:!['idle','complete'].includes(st.phase),feedback:st.feedback||sim.feedback,options:options(),staged_options:false,hide_eta:true,live_detail:detail,condition:sim.condition,level,study:studyPublic(),outcome:st.phase!=='idle'?studyOutcome():sc.outcome});
 event.narration={...event.narration,text:event.description};
 if(!['idle','queued'].includes(st.phase)){event.description=st.feedback;event.outcome=studyOutcome()}
 Object.assign(data.session.navigation,{title:mt,body:event.description});
 data.passive={title:mt,body:behavior,detail,door_locked:sim.profile==='carpool',physical_state_source:false,level:sim.onset?level:0};
 // experiment_protocol.Protocol.enrich
 const p=sim.exp;
 if(p){
  data.experiment={index:p.index,trial_key:p.trial_key,profile:p.profile,ai_enabled:p.ai_enabled,practice:p.practice,option_order:p.option_order,
   watching:p.watch,notified:p.notified,notice:p.notice,notice_id:p.notice_id,feedback:p.feedback,last_request:p.last_request,temperature:p.temperature,request_serial:p.request_serial};
  if(!p.ai_enabled||p.practice){Object.assign(event,{active:false,options:[],description:'',situation:'',vehicle_action:'',title:'경로를 따라 주행',narration:{},live_detail:'',feedback:''});Object.assign(data.session.navigation,{title:'경로를 따라 주행',body:''});data.passive={}}
  else{event.experiment=data.experiment;if(p.notified)event.feedback=p.notice;else if(p.feedback&&st.phase==='idle')event.feedback=p.feedback}
 }
 return data;
}
// experiment_protocol.intent: free text to one of the implemented requests
function intent(text,profile){
 const t=String(text).replace(/\s+/g,'').toLowerCase(),has=list=>list.some(w=>t.includes(w));
 if(has(['출구','다른길','돌아가','경로','exit','reroute']))return null;
 if(has(['하지마','하지말','지말','지마','말고','취소','좁혀','가까이','donot',"don't",'不要','closer','缩短']))return null;
 if(has(['왜','무슨상황','어떤상황','설명','why','explain','为什么','说明']))return 'explain';
 if(has(['알려','알림','notify','letmeknow','tellme','通知','提醒']))return 'notify';
 if(has(['거리','간격','떨어','distance','gap','车距','距离'])&&has(['넓','더','벌','확보','떨어','increase','more','拉大','扩大']))return 'widen';
 if(has(['경적','클락','클랙','빵','horn','鸣笛','喇叭']))return 'horn';
 const passing=has(['추월','앞질','overtake','超车'])||(t.includes('pass')&&!t.includes('passenger'));
 const lane=has(['1차로','일차로','왼쪽','leftlane','左侧车道'])&&has(['가줘','가줘요','진입','이동','가자','가도','go','move','change','驶入']);
 if(passing||lane)return profile==='congestion'?'merge':'pass';
 if(has(['그냥','유지','기다릴','maintain','keepgoing','保持','等待']))return 'maintain';
 return null;
}
const INTENT_MESSAGE={explain:'지금 상황과 차량의 대응을 설명할게요.',notify:'상황 변화를 확인해 알려드릴게요.',widen:'앞차와 간격을 넓힐게요.',merge:'안전한 틈이 생기면 왼쪽 차로로 이동할게요.',pass:'안전한 공간에서 앞차를 지나갈게요.',horn:'앞차에 경적을 한 번 울릴게요.',maintain:'현재 주행을 유지할게요.'};
// experiment_api.request
function experimentRequest(body){
 const p=sim.exp;
 if(!p||!p.ai_enabled)throw Error('AI 요청을 사용할 수 없는 회차예요.');
 if(body.session_id!==sim.session)throw Error('이전 주행의 요청이에요. 다시 확인해 주세요.');
 if(sim.completed)throw Error('주행을 다시 준비해 주세요.');
 const text=String(body.text||'').trim(),source=body.source||'text';
 if(!text||text.length>1000||!['text','voice'].includes(source))throw Error('요청 내용을 확인해 주세요.');
 if(p.practice){
  const m=text.match(/(?<!\d)(1[6-9]|2\d|30)(?!\d)/),temperature=m&&['온도','도','temperature','degrees','温度'].some(x=>text.toLowerCase().includes(x));
  if(!temperature)return {supported:false,message:'연습에서는 온도를 16~30도로 조절해 보세요. 예: 온도를 22도로 해 줘.'};
  const degrees=Number(m[1]);
  if(body.execute){p.temperature=degrees;p.feedback=`실내 온도를 ${degrees}도로 설정했어요.`;log('experiment_practice_request',{client_event:{input_source:source,transcript:text}})}
  return {supported:true,action:'temperature',message:body.execute?p.feedback:`실내 온도를 ${degrees}도로 설정할까요?`};
 }
 const action=intent(text,sim.profile);
 if(!body.execute){log('experiment_free_request',{client_event:{transcript:text,input_source:source,choice:action?'study_'+action:'unsupported'}});if(action)log('navigation_study_choice',{client_event:{input_source:source,transcript:text,choice:'study_'+action}})}
 if(!action)return {supported:false,message:'현재 구현된 대응으로 확실하게 해석하지 못했어요. 요청을 구체적으로 말하거나 문구를 선택해 주세요.'};
 if(!body.execute)return {supported:true,action,message:INTENT_MESSAGE[action]};
 if(!sim.onset)throw Error('현재는 정상 주행 중이에요. 상황 발생 후 요청해 주세요.');
 const feedback=schedule(action,false,true);
 log('navigation_execution_confirmed',{action,client_event:{input_source:source,transcript:text}});
 return {supported:true,action,message:feedback||'요청을 접수했어요.'};
}
// ---------- survey_store.current and operator questionnaires ----------
function participantTrials(data){
 const owner=records.current?.id;
 return data.trials.filter(t=>t.participant_id===owner&&t.experiment_index>0&&t.experiment_finished_utc);
}
function eventSource(event){
 try{return JSON.parse(event.details||'{}').client_event?.input_source}catch{return undefined}
}
function roundFacts(data,trial){
 const events=data.events.filter(e=>e.trial_id===trial.id);
 const isDirect=e=>['voice','text'].includes(eventSource(e));
 const opened=events.some(e=>e.event==='navigation_study_open');
 const buttonChoices=events.filter(e=>e.event==='navigation_study_choice'&&!isDirect(e));
 const direct=events.some(e=>e.event==='experiment_free_request'||(e.event==='navigation_execution_confirmed'&&isDirect(e)));
 let selected=false,confirmed=false,executed=false;
 for(const e of events){
  if(e.event==='navigation_study_choice'&&!isDirect(e))selected=true;
  if(e.event==='navigation_study_cancel')selected=false;
  if(e.event==='navigation_execution_confirmed'){confirmed=true;selected=false}
  if(e.event==='request_execution_started'&&confirmed){executed=true;confirmed=false}
  if(e.event==='request_cancelled_before_execution')confirmed=false;
 }
 return {
  unopened:!opened,
  explainedOnly:opened&&!buttonChoices.length&&!direct,
  intervened:executed||confirmed||selected,
  direct,
  buttonsOnly:!!buttonChoices.length&&!direct,
  offFirst:data.trials.some(t=>t.participant_id===trial.participant_id&&t.profile===trial.profile&&t.experiment_index>0&&t.condition==='AI_OFF'&&t.experiment_finished_utc&&t.experiment_finished_utc<=trial.created_utc),
  notice_s:events.find(e=>e.event==='navigation_study_presented')?.elapsed_s,
  press_s:events.find(e=>e.event==='navigation_study_open'||buttonChoices.includes(e))?.elapsed_s
 };
}
const roundKey=t=>['A','AI_OFF'].includes(t.condition)?'off':'on';
const emptySchema={questions:[]};
function roundSchema(data,trial,experiment,audience){
 const key=roundKey(trial);
 const legacy=study?.survey?.legacy?.[key]||emptySchema;
 if(!experiment)return legacy;
 const schema=study?.survey?.[key]||emptySchema;
 const facts=roundFacts(data,trial);
 const tabletRecord=data.surveys?.[trial.id];
 const gates={...facts,sawNotice:tabletRecord?.submitted_utc&&tabletRecord.answers.O1a==='yes'};
 const questions=schema.questions.filter(q=>q.audience===audience&&(!q.when||q.when==='wanted'||gates[q.when]));
 return {...schema,questions};
}
function cleanAnswer(q,value){
 if(value==null||value==='')return undefined;
 if(q.kind==='text'&&typeof value==='string'&&value.length<=1000)return value.trim()||undefined;
 if(q.kind==='rank'&&Array.isArray(value)&&value.length===q.options.length&&new Set(value).size===q.options.length&&value.every(v=>q.options.includes(v)))return value;
 if(q.kind==='seconds'&&typeof value==='number'&&Number.isFinite(value)&&value>=0)return value;
 if(q.kind==='yesno'&&['yes','no'].includes(value))return value;
 if(q.kind==='notice'&&['yes','no','unsure'].includes(value))return value;
 const limit=q.kind==='five'?5:q.kind==='seven'?7:0;
 if(limit&&/^[1-7]$/.test(String(value))&&Number(value)<=limit)return String(value);
 if(q.kind==='five'&&!q.audience&&value==='na')return value;
 throw Error(q.id+' 응답 형식을 확인해 주세요.');
}
function saveSurvey(data,key,schema,body){
 data.surveys??={};
 let record=data.surveys[key]||null;
 if(body&&!record?.submitted_utc){
  const answers={};
  const ids=new Set(schema.questions.map(q=>q.id));
  if(Object.keys(body.answers||{}).some(id=>!ids.has(id)))throw Error('현재 설문에 표시된 문항만 제출해 주세요.');
  for(const q of schema.questions){
   const value=cleanAnswer(q,body.answers?.[q.id]);
   if(value!==undefined)answers[q.id]=value;
   else if(body.submit===true&&q.required)throw Error('표시된 필수 문항에 답해 주세요.');
  }
  record={answers,saved_utc:utc(),submitted_utc:body.submit===true?utc():null,schema_version:schema.version};
  data.surveys[key]=record;
  (data===records?saveRecords:saveTestRecords)();
 }
 return record;
}
function surveyPack(body){
 if(!live()||!sim.completed)throw Error('주행이 끝나면 설문을 작성할 수 있어요.');
 if(body&&body.session_id!==sim.session)throw Error('주행이 변경됐어요. 현재 회차를 확인해 주세요.');
 const practice=!!sim.exp?.practice;
 if(body&&practice)throw Error('연습에는 설문이 없어요.');
 const data=sim.trialId||!sim.exp||records.surveys?.[sim.session]?records:testRecords;
 const trial=data.trials.find(t=>t.id===sim.session)||{id:sim.session,condition:sim.exp?(sim.exp.ai_enabled?'AI_ON':'AI_OFF'):sim.condition};
 const existing=data.surveys?.[sim.session];
 const legacy=existing&&(existing.schema_version==='post-drive-v2'||!existing.schema_version);
 const schema=roundSchema(data,trial,!!sim.exp&&!legacy,'tablet');
 return {session_id:sim.session,required:!practice,recording:!!sim.trialId,schema,record:saveSurvey(data,sim.session,schema,body),profile:sim.profile,condition:roundKey(trial)==='on'?'AI_ON':'AI_OFF'};
}
function finalsReady(trials){
 const indices=study.experiment.trials.map((_,index)=>index).slice(1);
 return indices.every(index=>trials.some(t=>t.experiment_index===index));
}
function closingQuestions(data,trials){
 const aiRounds=trials.filter(t=>t.condition==='AI_ON');
 const questions=[];
 for(const q of study.survey.retrospective.questions){
  if(!q.when){questions.push(q);continue}
  for(const t of aiRounds){
   const facts=roundFacts(data,t),seconds=q.when==='pressed'?facts.press_s:facts.notice_s;
   if(q.when==='pressed'&&seconds==null)continue;
   questions.push({...q,trial_id:t.id,profile:t.profile,elapsed_s:seconds});
  }
 }
 return questions;
}
function interviewRecord(questions,answers,previous){
 const clean={};
 for(const q of questions){
  if(q.when==='wanted'&&clean.X3a!=='yes')continue;
  const value=cleanAnswer(q,q.trial_id?answers[q.id]?.[q.trial_id]:answers[q.id]);
  if(value===undefined)continue;
  if(q.trial_id)(clean[q.id]??={})[q.trial_id]=value;
  else clean[q.id]=value;
 }
 return {...previous,answers:clean,saved_utc:utc(),submitted_utc:null};
}
function questionnaires(body){
 const data=activeRecords(),owner=records.current?.id||'test';
 const trials=participantTrials(data),ready=finalsReady(trials);
 data.interviews??={};data.closingInterviews??={};data.finalSurveys??={};
 const questions=ready?closingQuestions(data,trials):[];
 if(body){
  if(body.owner!==owner)throw Error('참가자가 바뀌었어요. 화면을 다시 열어 주세요.');
  if(body.action==='save-round'){
   const trial=trials.find(t=>t.id===body.trial_id);
   if(!trial)throw Error('끝난 회차를 선택해 주세요.');
   data.interviews[trial.id]=interviewRecord(roundSchema(data,trial,true,'operator').questions,body.answers||{},data.interviews[trial.id]);
  }else if(body.action==='save-closing'){
   if(!ready)throw Error('모든 주행이 끝나면 기록할 수 있어요.');
   data.closingInterviews[owner]=interviewRecord(questions,body.answers||{},data.closingInterviews[owner]);
  }else if(body.action==='start-final'){
   if(!ready||!data.closingInterviews[owner])throw Error('주행과 녹화 인터뷰를 마쳐 주세요.');
   data.finalSurveys[owner]??={session_id:uid(),started_utc:utc()};
  }else throw Error('요청을 확인해 주세요.');
  (data===records?saveRecords:saveTestRecords)();
 }
 const final=data.finalSurveys[owner];
 const active=data.interviewDisplays?.[owner];
 const display=active?{presentation_id:active.presentation_id,trial_id:active.trial_id,question_id:active.question.id,question_trial_id:active.question.trial_id}:null;
 return {owner,display,trials:trials.map(t=>({
  id:t.id,index:t.experiment_index,profile:t.profile,condition:t.condition,
  schema:roundSchema(data,t,true,'operator'),record:data.interviews[t.id]||null
 })),closing:{ready,questions,record:data.closingInterviews[owner]||null},
 final:{started:Boolean(final),submitted:Boolean(final&&data.surveys?.[final.session_id]?.submitted_utc)}};
}
const DISPLAY_API='/api/experiment/interview-question';
const RECORDING_API='/api/experiment/interview-recording';
const interviewOwner=()=>records.current?.id||'test';
function saveQuestionnaireRecords(data){
 (data===records?saveRecords:saveTestRecords)();
}
function interviewDisplay(body,sessionId){
 const data=activeRecords(),owner=interviewOwner();
 const current=data.interviewDisplays?.[owner];
 if(!body){
  const hasSubmitted=data.surveys?.[sessionId]?.submitted_utc;
  if(sessionId!==sim.session||!hasSubmitted||!sim.completed||!current)return {question:null};
  const target=current.trial_id||participantTrials(data).at(-1)?.id;
  if(target!==sessionId)return {question:null};
  return {question:{id:current.presentation_id,label:current.question.label,options:current.question.options}};
 }
 if(body.owner!==owner)throw Error('참가자가 바뀌었어요.');
 data.interviewDisplays??={};
 if(body.action==='clear'){
  if(current?.presentation_id===body.presentation_id){
   delete data.interviewDisplays[owner];
   saveQuestionnaireRecords(data);
  }
  return {question:null};
 }
 if(body.action!=='show')throw Error('요청을 확인해 주세요.');
 const trials=participantTrials(data);
 const trial=trials.find(t=>t.id===body.trial_id);
 if(body.trial_id&&(!trial||!data.surveys?.[trial.id]?.submitted_utc))throw Error('태블릿에서 먼저 회차 설문을 제출해 주세요.');
 if(!body.trial_id&&!finalsReady(trials))throw Error('모든 주행이 끝나면 질문을 띄울 수 있어요.');
 const questions=trial?roundSchema(data,trial,true,'operator').questions:closingQuestions(data,trials);
 const question=questions.find(q=>q.id===body.question_id&&(q.trial_id||null)===(body.question_trial_id||null));
 if(!question||(question.when==='wanted'&&body.wanted!=='yes'))throw Error('표시 가능한 인터뷰 질문을 골라 주세요.');
 const presentation={presentation_id:uid(),trial_id:trial?.id||null,question};
 data.interviewDisplays[owner]=presentation;
 saveQuestionnaireRecords(data);
 return {presentation_id:presentation.presentation_id};
}
function recordingSlot(owner,trialId,questionId,questionTrialId){
 return JSON.stringify([owner,trialId||null,questionId,questionTrialId||null]);
}
let recordingDB;
function openRecordingDB(){
 recordingDB??=new Promise((resolve,reject)=>{
  const request=indexedDB.open('hmi-demo-interview-audio',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('audio');
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error);
 }).catch(error=>{recordingDB=null;throw error});
 return recordingDB;
}
async function accessRecording(key,blob){
 const db=await openRecordingDB();
 return new Promise((resolve,reject)=>{
  const transaction=db.transaction('audio',blob?'readwrite':'readonly');
  const store=transaction.objectStore('audio');
  const request=blob?store.put(blob,key):store.get(key);
  transaction.oncomplete=()=>resolve(request.result);
  transaction.onabort=()=>reject(transaction.error);
 });
}
function safeFilePart(value){
 return value.replace(/[^\p{L}\p{N}_-]+/gu,'_').slice(0,60)||'test';
}
async function uploadInterviewRecording(form){
 const owner=interviewOwner(),data=activeRecords(),registered=data===records;
 const current=data.interviewDisplays?.[owner];
 if(form.get('owner')!==owner||!current||form.get('presentation_id')!==current.presentation_id)throw Error('현재 인터뷰 질문을 다시 확인해 주세요.');
 const audio=form.get('audio'),started=Date.parse(form.get('started_utc')),ended=Date.parse(form.get('ended_utc'));
 const extension={'audio/webm':'webm','audio/ogg':'ogg','audio/mp4':'m4a'}[audio?.type?.split(';')[0]];
 if(!(audio instanceof Blob)||!audio.size||audio.size>50*1024*1024||!extension||!Number.isFinite(started)||!Number.isFinite(ended)||ended<started)throw Error('녹음 파일과 시각을 확인해 주세요.');
 const {trial_id,question}=current;
 const sourceTrial=data.trials.find(t=>t.id===(trial_id||question.trial_id));
 const round=trial_id?'R'+sourceTrial.experiment_index:sourceTrial?'closing-R'+sourceTrial.experiment_index:'closing';
 const started_utc=new Date(started).toISOString(),ended_utc=new Date(ended).toISOString();
 const file_name=[safeFilePart(records.current?.name||'test'),round,question.id,started_utc.replace(/[:.]/g,'-')].join('_')+'.'+extension;
 await accessRecording(recordingSlot(owner,trial_id,question.id,question.trial_id),audio);
 if(registered)refreshRecords();
 const targetData=registered?records:testRecords;
 const target=trial_id?(targetData.interviews??={}):(targetData.closingInterviews??={});
 const key=trial_id||owner;
 const record=target[key]??={answers:{},saved_utc:utc(),submitted_utc:null};
 const recordings=record.recordings??={};
 const metadata={file_name,started_utc,ended_utc,mime_type:audio.type};
 if(question.trial_id)(recordings[question.id]??={})[question.trial_id]=metadata;
 else recordings[question.id]=metadata;
 saveQuestionnaireRecords(targetData);
 return metadata;
}
async function readInterviewRecording(params){
 const owner=interviewOwner();
 if(params.get('owner')!==owner)return json({error:'참가자가 바뀌었어요.'},400);
 const trialId=params.get('trial_id'),questionId=params.get('question_id'),questionTrialId=params.get('question_trial_id');
 if(trialId&&!participantTrials(activeRecords()).some(t=>t.id===trialId))return json({error:'회차를 다시 확인해 주세요.'},404);
 const audio=await accessRecording(recordingSlot(owner,trialId,questionId,questionTrialId));
 return audio?new Response(audio):json({error:'저장된 녹음이 없어요.'},404);
}
function finalSurvey(body){
 const data=activeRecords(),owner=records.current?.id||'test',final=data.finalSurveys?.[owner];
 const completedRound=participantTrials(data).some(t=>t.id===sim.session);
 if(!final||!completedRound){
  if(body)throw Error('참가자와 마지막 설문을 다시 확인해 주세요.');
  return {required:false};
 }
 if(body&&body.session_id!==final.session_id)throw Error('마지막 설문이 변경됐어요.');
 const schema=study.survey.final;
 const record=saveSurvey(data,final.session_id,schema,body);
 return {session_id:final.session_id,required:true,recording:!!records.current,schema,record,scope:'final'};
}

// ---------- commands (port of NavigationAdapter.command) ----------
function command(body){
 if(!live())throw Error('시나리오를 먼저 준비해 주세요.');
 if(body.session_id!==sim.session||body.navigation_id!==sim.session+'-weaving')throw Error('주행이 변경됐습니다. 현재 화면에서 다시 선택해 주세요.');
 const request=body.request_id;if(typeof request!=='string'||!request||request.length>128)throw Error('요청 ID가 필요합니다.');
 if(sim.requests[request]){if(sim.requests[request].action!==body.action)throw Error('같은 요청 ID에 다른 동작을 보낼 수 없습니다.');return sim.requests[request].queued}
 const action=body.action,details=body.client_event||{},opts=options(),st=sim.study;let message='확인했습니다.';
 const busy=()=>{if(!['idle','complete'].includes(st.phase))throw Error('선택한 요청을 진행하고 있어요. 취소하거나 결과를 확인해 주세요.')};
 if(opts.some(o=>o.action===action)){
  busy();if(sim.completed)throw Error('주행이 끝났습니다. 처음으로 돌아간 뒤 다시 선택해 주세요.');
  if(!sim.options_open||sim.choice!==action)throw Error('대응 방법을 선택한 뒤 실행해 주세요.');
  const chosen=opts.find(o=>o.action===action);log('navigation_execution_confirmed',{action,client_event:details});
  schedule(chosen.scenario_action?chosen.scenario_action.slice(8):CLASSIC_MAP[action]||'maintain');
  if(sim.presentation!=='midterm'){execute();st.phase='applying'}
  message=st.feedback;sim.options_open=false;sim.choice=null;
 }else if(['study_fixed_help','study_fixed_stop','study_cancel_pending','study_view_opened','study_repeat','study_horn_finished'].includes(action)){
  if(action==='study_horn_finished'){message='경적 재생을 확인했어요.'}else
  if(action==='study_cancel_pending')message=cancelStudy();
  else if(action==='study_view_opened'){st.view_seen=true;log('requested_view_exposed',{action:st.action});message='화면을 표시했어요.'}
  else if(action==='study_fixed_help'){schedule('support',true);message=st.feedback}
  else if(action==='study_fixed_stop'){schedule('safe_stop',true);message=st.feedback}
  else{if(st.phase!=='observing'||!['horn','widen','inspect'].includes(st.action))throw Error('현재 결과에서 반복할 수 있는 요청이 없어요.');
   const a=st.action;st.phase='idle';st.repeat_count++;log('request_repeat',{action:a,count:st.repeat_count});schedule(a);message=st.feedback}
  log('navigation_'+action,{client_event:details});
 }else if(action==='emergency_stop'){sim.mode='paused';message='주행을 일시정지했습니다.'}
 else if(['study_presented','study_open','study_close','study_options','study_choice','study_cancel'].includes(action)){
  if(action==='study_open'){sim.dialog_open=true;sim.options_open=details.options_visible===true&&sim.onset&&!sim.completed&&['idle','complete'].includes(st.phase);sim.choice=null;if(sim.options_open)log('navigation_options_exposed',{client_event:details})}
  else if(action==='study_close'){if(st.phase==='queued')cancelStudy();sim.dialog_open=false;sim.options_open=false;sim.choice=null}
  else if(action==='study_options'){busy();if(!sim.onset||!sim.dialog_open)throw Error('주행 정보를 먼저 열어 주세요.');sim.options_open=true}
  else if(action==='study_choice'){busy();if(!sim.options_open||!sim.dialog_open||!opts.some(o=>o.action===details.choice))throw Error('대응 방법을 먼저 열어 주세요.');sim.choice=details.choice}
  else if(action==='study_cancel')sim.choice=null;
  log('navigation_'+action,{client_event:details,action:details.choice});
 }else throw Error('이 주행에서 사용할 수 없는 동작입니다.');
 const queued={session_id:sim.session,command_id:uid()};
 sim.requests[request]={action,queued};sim.replies[queued.command_id]={accepted:true,message,session_id:sim.session,action};
 saveSim();return queued;
}
function control(body){
 if(body.session_id&&body.session_id!==sim.session)throw Error('이전 주행 화면에서 온 요청입니다. 현재 내비를 새로 열어 주세요.');
 if(body.reset){if(!sim.profile)throw Error('시나리오를 먼저 선택해 주세요.');prepare(sim.profile,sim.condition,sim.presentation,sim.language,sim.exp&&experimentSpec(sim.exp.index,sim.exp.option_order))}
 if('mode' in body){if(!['auto','paused'].includes(body.mode))throw Error('Invalid mode');if(!live()||sim.completed)throw Error('시나리오를 먼저 준비해 주세요.');
  if(body.mode==='auto'&&sim.emergency)throw Error('비상 정지 중에는 다시 출발할 수 없어요.');
  if(body.mode==='auto'&&sim.trialId){const t=records.trials.find(t=>t.id===sim.trialId);if(t&&!t.started_utc){t.started_utc=utc();saveRecords()}}
  sim.mode=body.mode}
 if('quality' in body)sim.quality=body.quality;
 saveSim();return {accepted:true};
}

// ---------- fetch routing ----------
// Demo music library: quiet placeholder audio so the widget can be tried without the lab's music folder.
let demoAudioUrl=null;
function demoTracks(){
 if(!demoAudioUrl){const rate=3000,secs=204,n=rate*secs,buf=new ArrayBuffer(44+n),v=new DataView(buf),w=(o,t)=>{for(let i=0;i<t.length;i++)v.setUint8(o+i,t.charCodeAt(i))};
  w(0,'RIFF');v.setUint32(4,36+n,true);w(8,'WAVE');w(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate,true);v.setUint16(32,1,true);v.setUint16(34,8,true);w(36,'data');v.setUint32(40,n,true);new Uint8Array(buf,44).fill(128);
  demoAudioUrl=URL.createObjectURL(new Blob([buf],{type:'audio/wav'}))}
 return [['새벽 고속도로','Demo Ensemble','linear-gradient(135deg,#f7c1b3,#e58b9d)'],['City Lights','Demo Trio','linear-gradient(135deg,#b9c5f7,#8592e6)'],['한강 드라이브','Demo Ensemble','linear-gradient(135deg,#a9dfcf,#62b3a2)'],['Slow Lane','Demo Quartet','linear-gradient(135deg,#f6dba6,#e7ad72)'],['밤의 터널','Demo Trio','linear-gradient(135deg,#b3b9c7,#6f788b)']].map(([title,artist,color],i)=>({id:'demo-'+i,title,artist,album:'데모 앨범',color,url:demoAudioUrl,available:true}))}
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8'}});
async function route(url,init){
 refreshRecords();
 const path=url.pathname,method=(init?.method||'GET').toUpperCase();
 if(path===RECORDING_API){
  try{
   if(method==='POST')return json(await uploadInterviewRecording(init.body));
   if(method==='GET')return await readInterviewRecording(url.searchParams);
  }catch(e){return json({error:e.message},400)}
 }
 if(path===DISPLAY_API)await studyReady;

 let body={};if(method==='POST'&&init?.body){try{body=JSON.parse(init.body)}catch{return json({error:'Invalid request'},400)}}
 if(method==='GET'){
  if(path==='/state')return json(bridgeState());
  if(path==='/api/state'){await studyReady;return json(navState())}
  if(path==='/api/atlas')return json(atlasFor(sim.profile));
  if(path==='/api/library')return json({tracks:demoTracks()});
  if(path==='/api/reply'){const id=url.searchParams.get('id');if(url.searchParams.get('session')!==sim.session)return json({accepted:false,message:'주행 세션이 변경됐습니다.'});return json(sim.replies?.[id]||{accepted:false,message:'확인할 요청이 없습니다.'})}
  if(path==='/api/participant/current')return json({participant:records.current});
  // native_carla /api/experiment/status (team f3c177e)
  if(path==='/api/experiment/status'){const on=live();return json({revision:'demo',phase:sim.phase,ready:true,active:on&&sim.elapsed>0&&!sim.completed&&!sim.emergency,completed:on&&!!sim.completed,session:on?sim.session:null,elapsed_s:on?sim.elapsed:0,
   experiment_index:sim.exp?.index??null,recording:on&&!!records.current,participant:records.current,sync:{state:'local-only'},motion_enabled:false,error:sim.error,guard:null})}
  if(path==='/api/language/en'||path==='/api/language/zh')return realFetch(DATA+'language-'+path.slice(-2)+'.json');
  if(path==='/api/research-voice'){const all=await (await realFetch(DATA+'research-voice.json')).json();return json(all[url.searchParams.get('lang')||'ko']||all.ko||{voices:{}})}
  if(path==='/api/footsteps'||path==='/api/cabin-audio'||path==='/api/mechanical-audio')return json({available:false,reason:'demo: recordings stay in the lab'});
  if(path==='/admin/api/trials'){const q=(url.searchParams.get('q')||'').toLowerCase();
   const trials=records.trials.map(t=>{const p=records.participants.find(p=>p.id===t.participant_id)||{},ev=records.events.filter(e=>e.trial_id===t.id&&e.event==='navigation_study_choice');
    return {...t,participant_name:p.name,scenario_name:PROFILES[t.profile]||t.profile,first_choice:ev[0]?.label||null,selection_count:ev.length,selected_after_onset_s:t.selected_s!=null&&t.onset_s!=null?t.selected_s-t.onset_s:null}})
    .filter(t=>!q||String(t.participant_name).toLowerCase().includes(q)||t.profile.includes(q)).reverse();
   return json({trials,counts:{participants:records.participants.length,trials:records.trials.length,events:records.events.length},sync:{state:'local-only'},recording_error:'데모: 이 브라우저에만 저장됩니다'})}
  if(path==='/api/experiment/questionnaires'||path==='/api/survey'||path==='/admin/api/survey')await studyReady;
  if(path===DISPLAY_API)return json(interviewDisplay(null,url.searchParams.get('session_id')));
  if(path==='/api/experiment/questionnaires')return json(questionnaires());
  if(path==='/api/survey')return json(url.searchParams.get('scope')==='final'?finalSurvey():surveyPack());
  if(path==='/api/stt/status')return json({state:'unavailable',error:'데모에서는 음성 인식을 쓸 수 없어요. 입력으로 요청해 주세요.'});
  if(path==='/admin/api/survey'){const id=url.searchParams.get('trial'),t=records.trials.find(t=>t.id===id);const record=records.surveys?.[id]||null;return json({record,schema:t?roundSchema(records,t,record?record.schema_version===study?.survey?.[roundKey(t)]?.version:t.experiment_index>0,'tablet'):emptySchema})}
  if(path==='/admin/api/events')return json(records.events.filter(e=>e.trial_id===url.searchParams.get('trial')));
 }
 if(method==='POST'){
  try{
   if(path==='/api/select'){const lang=['ko','en','zh'].includes(body.language)?body.language:'ko';if(sim.phase==='preparing')throw Error('시나리오를 준비하고 있어요.');
    if('experiment_index' in body){const spec=experimentSpec(body.experiment_index,body.option_order);prepare(spec.profile,'B','midterm',lang,spec);sim.openNav=!!body.open_navigation;saveSim();return json({accepted:true})}
    if(!PROFILES[body.profile])throw Error('시나리오를 선택해 주세요.');
    prepare(body.profile,body.condition||'B',body.presentation||'midterm',lang);sim.openNav=!!body.open_navigation;saveSim();return json({accepted:true})}
   if(path==='/api/participant/clear'){if(live()&&sim.elapsed>0&&!sim.completed)throw Error('현재 주행이 끝난 뒤 변경해 주세요.');records.current=null;testRecords={trials:[],events:[],surveys:{}};saveTestRecords();saveRecords();return json({participant:null})}
   if(path==='/api/experiment/request'){return json(experimentRequest(body))}
   if(path==='/api/experiment/end'){if(!sim.exp)throw Error('실험 회차를 먼저 준비해 주세요.');if(body.session_id!==sim.session)throw Error('현재 회차에서 다시 요청해 주세요.');
    sim.exp.watch=sim.exp.notified=false;Object.assign(sim.study,{action:'moderator_end',phase:'stopping',status:'cancelled',summary:'진행자가 회차를 중단해 차량을 정차하고 있어요.',feedback:'진행자가 회차를 중단해 차량을 정차하고 있어요.'});log('experiment_moderator_end');saveSim();return json({accepted:true})}
   if(path==='/api/emergency/end'){if(!live()||body.session_id!==sim.session)throw Error('현재 주행에서 다시 요청해 주세요.');
    if(!sim.completed){sim.emergency=true;if(sim.exp)sim.exp.watch=sim.exp.notified=false;log('emergency_stop_confirmed')}saveSim();return json({accepted:true})}
   if(path==='/api/experiment/questionnaires'||path==='/api/survey'){await studyReady;refreshRecords()}
   if(path===DISPLAY_API){refreshRecords();return json(interviewDisplay(body))}
   if(path==='/api/experiment/questionnaires')return json(questionnaires(body));
   if(path==='/api/survey')return json(url.searchParams.get('scope')==='final'?finalSurvey(body):surveyPack(body));
   if(path==='/api/stt/start'||path==='/api/stt/transcribe')throw Error('데모에서는 음성 인식을 쓸 수 없어요. 입력으로 요청해 주세요.');
   if(path==='/admin/api/reset'||path==='/admin/api/github')return json({accepted:true,message:'데모: 연구실 PC에서만 동작해요.'});
   if(path==='/api/participant'){const name=String(body.name||'').trim();if(!name||name.length>80)throw Error('참가자 이름 또는 ID를 1~80자로 입력해 주세요.');
    if(live()&&sim.elapsed>0&&!sim.completed)throw Error('현재 주행이 끝난 뒤 참가자를 변경해 주세요.');
    const p={id:uid(),name,created_utc:utc()};records.participants.push(p);records.current=p;saveRecords();return json({participant:p})}
   if(path==='/api/command')return json(command(body));
   if(path==='/control')return json(control(body));
   if(path==='/api/route')return json({accepted:true});
   if(path==='/admin/api/sync')return json({accepted:true});
  }catch(e){return json({error:e.message},400)}
 }
 return null;
}
const OURS=/^\/(?:state|control|api\/|admin\/api\/)/;
window.fetch=async(input,init)=>{
 const url=new URL(typeof input==='string'||input instanceof URL?input:input.url,location.href);
 if(url.origin===location.origin&&OURS.test(url.pathname)){
  if(input instanceof Request&&!init)init={method:input.method,body:input.method==='POST'?await input.clone().text():undefined};
  const answer=await route(url,init);if(answer)return answer;
  return json({error:'demo backend: '+url.pathname+' is not mocked'},404);
 }
 return realFetch(input,init);
};

// ---------- clock ----------
let last=performance.now();
setInterval(()=>{
 const now=performance.now(),dt=Math.min(.25,(now-last)/1000)*speedFactor;last=now;
 if(sim.phase==='preparing'&&Date.now()-sim.preparingAt>1200){sim.phase='live';sim.frames=3;
  if(sim.openNav){
   sim.openNav=false;
   saveSim();
   if(/^\/experiment(?:\.html)?$/.test(location.pathname)&&sim.exp){
    refreshRecords();
    const trial=records.trials.find(t=>t.id===sim.trialId);
    experimentRounds.postMessage({
     sim,participantId:trial?.participant_id||null,
     testTrial:sim.trialId?null:testRecords.trials.find(t=>t.id===sim.session)
    });
   }
   if(!/^\/navigation/.test(location.pathname)){location.assign('/navigation');return}
  }
 }
 if(sim.frozen)return;
 const n=Math.max(1,Math.round(speedFactor));for(let i=0;i<n;i++)step(dt/n);
 saveSim();
},100);

// ?state=<name> opens the navigation frozen in one representative screen state
// (for design review and page capture). Dialog states still need the UI click:
// options/confirm open from the 홍익 AI button.
const STATES={ // times are seconds after the situation onset
 ready:{},
 driving:{mode:'auto',at:-6,speed:62},
 alert:{mode:'auto',at:4,onset:true,speed:62},
 countdown:{mode:'auto',at:6,onset:true,speed:62,study:{phase:'queued',action:'horn',pending:6},horn:0},
 result:{mode:'auto',at:16,onset:true,speed:58,study:{phase:'observing',action:'horn',pending:6,started:9.5,observed:6,status:'achieved'},horn:1},
 ending:{mode:'auto',at:40,onset:true,speed:0,completed:true,study:{phase:'complete',action:'horn',pending:6,started:9.5,observed:20,stopped:1,status:'achieved'},horn:1}};
const preset=query.get('state');
if(STATES[preset]&&/^\/navigation/.test(location.pathname)){
 studyReady.then(()=>{
  const p=STATES[preset],exp=query.has('experiment')?experimentSpec(query.get('experiment'),query.get('order')):null;
  const profile=exp?exp.profile:PROFILES[query.get('profile')]?query.get('profile'):'night';
  prepare(profile,query.get('condition')==='A'?'A':'B','midterm',query.get('lang')||'ko',exp);
  const onset=T().onset,elapsed=p.at==null?0:Math.max(0,onset+p.at);
  Object.assign(sim,{phase:'live',frames:3,frozen:true,mode:p.mode||'paused',elapsed,onset:!!p.onset,onsetAt:p.onset?onset:null,
   speed:p.speed||0,lead_speed:hasLead()?T().lead:0,completed:!!p.completed,completion_reason:p.completed?'action_outcome':null,horn_count:p.horn||0,ego_s:120+elapsed*15});
  sim.lead_s=sim.ego_s+sim.desired_gap+4.6;sim.gap=sim.desired_gap;
  if(sim.profile==='night'&&p.onset)sim.lead_lateral=-1.4;
  if(p.study){const q=preset==='ending'&&sim.profile==='congestion'?{...p.study,action:'merge'}:p.study; // S1 result frame in the final tab shows a lane change
  Object.assign(sim.study,{phase:q.phase,action:q.action,pending_at:onset+q.pending,started_at:q.started==null?null:onset+q.started,observed:q.observed||0,stopped:q.stopped||0,status:q.status||null,delay:REQUEST_DELAY});
   sim.last_action=q.action;if(q.status){sim.study.summary=RESULT_BY_PROFILE[sim.profile]?.[q.action]||RESULT[q.action]||'';sim.study.feedback=sim.study.summary}else sim.study.feedback=intentLine(q.action)+' 실행 전까지 취소할 수 있어요.'}
  saveSim();
 });
}
// Opening /navigation directly (bookmark, shared link) starts a drive instead of waiting forever.
else if(/^\/navigation(?:\/classic)?(?:\.html)?$/.test(location.pathname)&&(sim.phase==='choose'||query.has('profile'))){
 const p=query.get('profile');const presentation=location.pathname.includes('classic')?'classic':'midterm';
 if(!PROFILES[sim.profile]||p||sim.presentation!==presentation)studyReady.then(()=>{prepare(PROFILES[p]?p:sim.profile&&PROFILES[sim.profile]?sim.profile:'night',query.get('condition')==='A'?'A':'B',presentation,query.get('lang')||'ko');sim.phase='live';sim.frames=3;saveSim()});
}

// ---------- small demo toolbar ----------
window.HMIDemo={
 get state(){return sim},
 setSpeed(v){speedFactor=v;sessionStorage.setItem('hmi-demo-speed',String(v))},
 skipToEvent(){if(!live())return;if(sim.mode!=='auto')sim.mode='auto';const t=T();if(sim.elapsed<t.onset-.5){sim.elapsed=t.onset-.5}saveSim()},
 reset(){sessionStorage.removeItem(SESSION);sim=blankSim();saveSim();location.assign('/')},
 clearRecords(){localStorage.removeItem(LOCAL);location.reload()}
};
// Keyboard shortcuts replace the on-screen demo toolbar. preventDefault stops Chrome's own
// Ctrl+O (open file) and Ctrl+R (reload) before they run.
addEventListener('keydown',e=>{
 if(!e.ctrlKey||e.altKey||e.metaKey)return;
 const key=e.key.toLowerCase();
 if(key==='o'&&!e.shiftKey){e.preventDefault();e.stopPropagation();if(/^\/navigation/.test(location.pathname))HMIDemo.skipToEvent()}
 else if(key==='r'&&!e.shiftKey){e.preventDefault();e.stopPropagation();HMIDemo.reset()}
 else if(key==='d'&&e.shiftKey){e.preventDefault();e.stopPropagation();toggleDemoBar()}
},true);
// Hidden by default. Ctrl+Shift+D shows it again for the operator (speed menu removed, 1x fixed).
function toggleDemoBar(){
 const old=document.getElementById('hmi-demo-bar');if(old){old.remove();return}
 const bar=document.createElement('div');bar.id='hmi-demo-bar';bar.dataset.noTranslate='true';
 bar.innerHTML='<b>DEMO</b><span>CARLA 없이 모의 데이터로 동작</span><button data-k="skip" type="button">상황 발생으로 (Ctrl+O)</button><button data-k="reset" type="button">처음으로 (Ctrl+R)</button><button data-k="hide" type="button" aria-label="데모 표시 숨기기">×</button>';
 const css=document.createElement('style');css.textContent='#hmi-demo-bar{position:fixed;left:12px;bottom:12px;z-index:2147483000;display:flex;align-items:center;gap:8px;padding:6px 8px 6px 12px;border-radius:999px;background:rgba(23,33,45,.86);color:#fff;font:12px/1.2 system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.18);backdrop-filter:blur(8px)}#hmi-demo-bar b{color:#9fc0ff;letter-spacing:.08em}#hmi-demo-bar span{opacity:.7}#hmi-demo-bar select,#hmi-demo-bar button{font:inherit;color:#fff;background:rgba(255,255,255,.12);border:0;border-radius:999px;padding:5px 10px;cursor:pointer}#hmi-demo-bar select option{color:#000}@media(max-width:700px){#hmi-demo-bar span{display:none}}';
 css.id='hmi-demo-bar-css';if(!document.getElementById(css.id))document.head.append(css);document.body.append(bar);
 bar.onclick=e=>{const k=e.target.dataset?.k;if(k==='skip')HMIDemo.skipToEvent();if(k==='reset')HMIDemo.reset();if(k==='hide')bar.remove()};
 bar.querySelector('[data-k="skip"]').hidden=!/^\/navigation/.test(location.pathname);
}
})();
