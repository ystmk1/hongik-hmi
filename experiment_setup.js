/* Operator-only experiment setup. Participant navigation remains unchanged. */
(function(root){
 'use strict';
 class RunProgress{
  constructor(value={}){this.current=value.current??null;this.session=value.session||null;this.owner=value.owner||null;this.done=new Set(value.done||[])}
  select(index){this.current=index;this.session=null}
  reset(owner=null){this.current=null;this.session=null;this.owner=owner;this.done.clear()}
  observe(state){
   if(state.phase!=='live'||this.current===null||state.experiment_index!==this.current)return;
   if(!this.session&&!state.completed)this.session=state.session;
   if(this.session&&this.session===state.session&&state.completed)this.done.add(this.current);
  }
  json(){return {current:this.current,session:this.session,owner:this.owner,done:[...this.done]}}
 }
 if(typeof module!=='undefined'&&module.exports){module.exports={RunProgress};return}
 const $=id=>document.getElementById(id),labels=['연습\n2분','S1 정체\nAI OFF','S1 정체\nAI ON','S2 졸음운전\nAI OFF','S2 졸음운전\nAI ON'];
 let saved={};try{saved=JSON.parse(sessionStorage.getItem('lab-final-progress')||'{}')}catch{}
 const progress=new RunProgress(saved);let selecting=false,endArmed=0,latest=null;
 function persist(){sessionStorage.setItem('lab-final-progress',JSON.stringify(progress.json()))}
 function marks(){
  const next=[0,1,2,3,4].find(i=>!progress.done.has(i));
  for(const [i,b] of [...$('rounds').children].entries()){b.classList.toggle('current',i===progress.current);b.classList.toggle('done',progress.done.has(i)&&i!==progress.current);b.classList.toggle('next',i===next&&i!==progress.current)}
  $('now-round').textContent=progress.current===null?'선택 전':labels[progress.current].replace('\n',', ');
 }
 async function get(path,allowUnavailable=false){const r=await fetch(path),d=await r.json();if(!r.ok||(!allowUnavailable&&d.error))throw Error(d.error||'연결을 확인해 주세요.');return d}
 async function post(path,body){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),d=await r.json();if(!r.ok||d.error)throw Error(d.error||'요청을 처리하지 못했어요.');return d}
 for(let i=0;i<labels.length;i++){
  const b=document.createElement('button');b.textContent=labels[i];
  b.onclick=async()=>{
   if(selecting)return;selecting=true;for(const item of $('rounds').children)item.disabled=true;
   try{
    const name=$('name').value.trim(),test=$('test').checked;if(!test&&!name)throw Error('참가자 ID를 입력하거나 테스트를 선택해 주세요.');
    let {participant}=await get('/api/participant/current');
    if(test&&participant){await post('/api/participant/clear',{});participant=null}
    else if(!test&&participant?.name!==name){const r=await post('/api/participant',{name});participant=r.participant||r}
    const owner=test?'test':participant?.id;
    if(progress.owner!==owner)progress.reset(owner);
    await post('/api/select',{experiment_index:i,option_order:Number($('order').value),open_navigation:true});
    progress.select(i);persist();marks();$('status').textContent=labels[i].replace('\n',', ')+' 준비 중';
   }catch(e){$('status').textContent=e.message}finally{selecting=false}
  };$('rounds').append(b);
 }
 $('new-participant').onclick=async()=>{
  if(latest?.active)return;
  try{await post('/api/participant/clear',{});progress.reset();persist();marks();$('name').value='';$('test').checked=false;$('status').textContent='새 참가자 ID를 입력해 주세요. 기존 실험 기록은 보존됩니다.';$('name').focus()}catch(e){$('status').textContent=e.message}
 };
 $('stt').onclick=async()=>{try{const r=await post('/api/stt/start',{});$('speech').textContent=r.message||r.state}catch(e){$('speech').textContent=e.message}};
 $('end').onclick=async()=>{
  if(!endArmed){$('end').classList.add('armed');$('end').textContent='한 번 더 누르면 회차를 중단해요';endArmed=setTimeout(()=>{endArmed=0;$('end').classList.remove('armed');$('end').textContent='회차 중단, 감속 정차'},3000);return}
  clearTimeout(endArmed);endArmed=0;$('end').classList.remove('armed');$('end').textContent='회차 중단, 감속 정차';
  try{const s=await get('/state');await post('/api/experiment/end',{session_id:s.scenario?.session});$('status').textContent='회차 중단, 감속 정차 중'}catch(e){$('status').textContent=e.message}
 };
 function syncText(s){
  if(s.error)return 'Drive 동기화 오류, PC 원본은 유지됩니다';
  if(s.state==='written-to-drive-folder')return 'Drive 동기화 폴더에 복사 완료, 클라우드 업로드는 Drive 앱에서 확인';
  if(s.state==='waiting-for-drive-desktop')return 'PC 저장 중, 이 PC의 Google Drive 연결 확인 필요';
  return 'PC 저장 중, Google Drive 연결 미설정';
 }
 async function poll(){
  try{
   const s=await get('/api/experiment/status');latest=s;
   if(s.participant&&progress.owner===s.participant.id&&!$('name').value)$('name').value=s.participant.name;
   progress.observe(s);persist();marks();
   const state=s.guard?'주행 중단':s.completed?'회차 종료, 설문 제출 후 다음 회차':s.active?'주행 중 '+Math.floor(s.elapsed_s/60)+'분 '+Math.floor(s.elapsed_s%60)+'초':s.phase==='live'?(s.ready?'준비 완료, 탑승객 출발 대기':'카메라와 주행 제어 준비 중'):'대기';
   $('now-state').textContent=state;for(const b of $('rounds').children)b.disabled=selecting||s.phase==='preparing'||s.active;
   $('new-participant').disabled=s.active||s.phase==='preparing';
   if(s.guard||s.error)$('status').textContent=s.guard||s.error;
   else if(s.phase==='live')$('status').textContent=s.completed?'회차 종료. 설문과 인터뷰를 마친 뒤 다음 회차를 선택하세요.':s.active?'주행 중, 내비게이션에서 상황과 대응 확인':s.ready?'준비 완료. 내비게이션에서 출발하세요.':'카메라와 주행 제어 준비 중';
   $('recording-state').textContent=s.recording?'현재 회차: 참가자 기록 저장 중, 설문과 UX와 주행 신호를 같은 회차에 보관':s.phase==='live'?'현재 회차: 참가자 없는 테스트, 설문은 실험 DB에 저장되지 않음':'참가자 ID를 등록하고 회차를 선택하면 실험 기록이 저장됩니다.';
   $('recording-state').dataset.recording=String(s.recording);$('sync-state').textContent=syncText(s.sync||{});
   $('build-state').textContent='실행 버전 '+s.revision+', 모션 '+(s.motion_enabled?'ON':'OFF');
   const v=await get('/api/stt/status',true);$('speech').textContent=v.state==='ready'?'로컬 STT 준비 완료 (한국어, 영어, 중국어)':v.error||'음성 모델 준비 중 또는 대기 중';
  }catch(e){$('status').textContent='실행 서버 연결을 확인해 주세요. '+e.message}
  setTimeout(poll,3000);
 }
 marks();poll();
})(globalThis);

/* Questionnaire records on the operator's experiment page. */
(()=>{
'use strict';
const $=id=>document.getElementById(id);
const path='/api/experiment/questionnaires';
const rounds=$('questionnaire-rounds'),dialog=$('interview-dialog'),fields=$('interview-fields');
const form=$('interview-form'),status=$('interview-status'),closing=$('closing-interview'),startFinal=$('start-final');
let dashboard=null,editing=null,saving=false,loading=false;
const profileName=profile=>profile==='congestion'?'S1 정체':'S2 졸음운전';
const roundName=round=>profileName(round.profile)+', '+(round.condition==='AI_ON'?'AI O':'AI X');

async function request(body){
 const response=await fetch(path,body?{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
 }:{cache:'no-store'});
 const data=await response.json();
 if(!response.ok||data.error)throw Error(data.error||'기록 서버 연결을 확인해 주세요.');
 return data;
}
const displayPath='/api/experiment/interview-question',recordingPath='/api/experiment/interview-recording';
const recordingState=$('interview-recording-state'),recordingTime=$('interview-recording-time');
const stopAudio=$('stop-interview-audio'),endQuestion=$('end-interview-question');
let activeQuestion=null,changingQuestion=false;
const sameQuestion=(a,b)=>a.id===b.id&&a.trial_id===b.trial_id;

async function interviewRequest(url,body){
 const response=await fetch(url,body?{method:'POST',body,headers:body instanceof FormData?undefined:{'Content-Type':'application/json'}}:{cache:'no-store'});
 if(!response.ok){
  const data=await response.json();
  throw Error(data.error||'인터뷰 요청을 처리하지 못했어요.');
 }
 return response;
}
function updateRecordingState(message=''){
 recordingState.textContent=message;
 const recording=activeQuestion?.recorder?.state==='recording';
 recordingState.dataset.recording=String(recording);
 recordingTime.hidden=!recording;
 stopAudio.hidden=!recording;
 endQuestion.hidden=!activeQuestion;
 endQuestion.disabled=changingQuestion;
 for(const row of editing?.rows||[]){
  row.show.setAttribute('aria-pressed',String(Boolean(activeQuestion&&sameQuestion(activeQuestion.question,row.question))));
  row.show.disabled=changingQuestion;
 }
}
function updateRecordingTime(){
 const started=activeQuestion?.startedAt;
 if(!started)return;
 const seconds=Math.floor((Date.now()-started)/1000);
 recordingTime.textContent=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}
setInterval(updateRecordingTime,250);

async function beginRecording(current){
 let stream;
 try{
  if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder)throw Error('Microphone unavailable');
  stream=await navigator.mediaDevices.getUserMedia({audio:true});
  if(activeQuestion!==current||current.clearing||changingQuestion||!dialog.open){
   stream.getTracks().forEach(track=>track.stop());
   return;
  }
  const recorder=new MediaRecorder(stream);
  const chunks=[];
  recorder.addEventListener('dataavailable',event=>{if(event.data.size)chunks.push(event.data)});
  current.result=new Promise(resolve=>{
   recorder.addEventListener('stop',()=>{
    stream.getTracks().forEach(track=>track.stop());
    resolve(new Blob(chunks,{type:recorder.mimeType||chunks[0]?.type}));
   },{once:true});
   recorder.addEventListener('error',()=>{
    stream.getTracks().forEach(track=>track.stop());
    resolve(null);
    if(activeQuestion===current)updateRecordingState('녹음 안 됨');
   },{once:true});
  });
  recorder.start();
  current.recorder=recorder;
  current.startedAt=Date.now();
  updateRecordingTime();
  updateRecordingState('녹음 중');
 }catch{
  stream?.getTracks().forEach(track=>track.stop());
  if(activeQuestion===current)updateRecordingState('질문 표시 중, 녹음 안 됨');
 }
}
function finishRecording(current){
 if(current?.upload)return current.upload;
 if(!current?.recorder||current.recorder.state!=='recording')return;
 current.recorder.stop();
 const endedAt=Date.now();
 updateRecordingState('녹음 저장 중');
 current.upload=(async()=>{
  const audio=await current.result;
  if(!audio?.size){updateRecordingState('녹음 안 됨');return}
  const body=new FormData();
  body.set('audio',audio);
  body.set('owner',current.owner);
  body.set('presentation_id',current.presentationId);
  body.set('started_utc',new Date(current.startedAt).toISOString());
  body.set('ended_utc',new Date(endedAt).toISOString());
  try{
   const response=await interviewRequest(recordingPath,body);
   const recording=await response.json();
   const row=editing?.rows.find(row=>sameQuestion(row.question,current.question));
   if(row&&editing===current.editor){row.listen.hidden=false;row.listen.title=recording.file_name}
   updateRecordingState('녹음 저장 완료');
  }catch(e){updateRecordingState('녹음을 저장하지 못했어요. '+e.message)}
 })();
 return current.upload;
}
function clearQuestion(){
 const current=activeQuestion;
 if(!current)return;
 if(current.clearing)return current.clearing;
 current.clearing=(async()=>{
  await finishRecording(current);
  const body=JSON.stringify({owner:current.owner,action:'clear',presentation_id:current.presentationId});
  await interviewRequest(displayPath,body);
  if(activeQuestion===current){activeQuestion=null;updateRecordingState()}
 })().finally(()=>{current.clearing=null});
 return current.clearing;
}
async function showQuestion(row){
 if(changingQuestion||row.field.hidden||!editing)return;
 const editor=editing,{question}=row;
 changingQuestion=true;
 updateRecordingState();
 try{
  if(activeQuestion?.clearing)await activeQuestion.clearing;
  else await finishRecording(activeQuestion);
  if(editing!==editor||!dialog.open||!row.field.isConnected||row.field.hidden)return;
  const selected=editor.rows.find(row=>row.question.id==='X3a')?.read();
  const body=JSON.stringify({owner:editor.owner,action:'show',trial_id:editor.id,question_id:question.id,question_trial_id:question.trial_id,wanted:selected});
  const response=await interviewRequest(displayPath,body);
  const result=await response.json();
  const current={owner:editor.owner,question,editor,presentationId:result.presentation_id};
  activeQuestion=current;
  if(editing!==editor||!dialog.open||row.field.hidden){await clearQuestion();return}
  changingQuestion=false;
  updateRecordingState('질문 표시 중, 마이크 준비 중');
  beginRecording(current);
 }catch(e){updateRecordingState(e.message)}
 finally{
  changingQuestion=false;
  endQuestion.disabled=false;
  for(const row of editing?.rows||[])row.show.disabled=false;
 }
}
async function dismissQuestion(){
 try{await clearQuestion()}
 catch(e){updateRecordingState(e.message)}
}
stopAudio.onclick=()=>finishRecording(activeQuestion);
endQuestion.onclick=dismissQuestion;

async function listenToRecording(row){
 const editor=editing;
 const params=new URLSearchParams({owner:editor.owner,question_id:row.question.id});
 if(editor.id)params.set('trial_id',editor.id);
 if(row.question.trial_id)params.set('question_trial_id',row.question.trial_id);
 row.listen.disabled=true;
 try{
  const response=await interviewRequest(recordingPath+'?'+params);
  const audio=await response.blob();
  if(editing!==editor||!row.field.isConnected)return;
  const url=URL.createObjectURL(audio);
  if(row.audio.src)URL.revokeObjectURL(row.audio.src);
  row.audio.src=url;row.audio.hidden=false;
  await row.audio.play();
 }catch(e){status.textContent=e.message}
 finally{row.listen.disabled=false}
}
function releaseAudio(){
 for(const audio of fields.querySelectorAll('audio[src]')){
  audio.pause();
  URL.revokeObjectURL(audio.src);
  audio.removeAttribute('src');
  audio.hidden=true;
 }
}
function updateDashboard(data){
 const changed=JSON.stringify(dashboard?.trials)!==JSON.stringify(data.trials);
 if(editing&&editing.owner!==data.owner&&dialog.open)endInterview();
 dashboard=data;
 if(changed){
  rounds.replaceChildren();
  for(const round of [...data.trials].reverse()){
   const button=document.createElement('button');
   button.type='button';button.className='btn-secondary';
   button.textContent=roundName(round)+(round.record?' (저장됨)':'');
   button.onclick=()=>openInterview(round.id);
   rounds.append(button);
  }
 }
 $('questionnaire-status').textContent=data.trials.length?'완료한 회차를 선택해 인터뷰를 기록하세요.':'주행이 끝나면 해당 회차의 인터뷰를 기록할 수 있어요.';
 closing.disabled=!data.closing.ready||saving;
 startFinal.disabled=!data.closing.record||data.final.started||saving;
 $('open-final').hidden=!(window.HMIDemo&&data.final.started&&!data.final.submitted);
 $('final-status').textContent=data.final.submitted?'마지막 설문 제출 완료':data.final.started?'태블릿에서 응답 대기 중':data.closing.ready?'녹화 인터뷰를 저장하면 마지막 설문을 시작할 수 있어요.':'모든 본 주행 후 녹화 인터뷰를 열 수 있어요.';
 if(dialog.open&&editing?.id){
  const questions=data.trials.find(t=>t.id===editing.id)?.schema.questions;
  if(questions&&questions.map(q=>q.id).join()!==editing.rows.map(row=>row.question.id).join()){
   const answers=readAnswers(false);
   renderFields(questions,answers,data.trials.find(t=>t.id===editing.id)?.record?.recordings);
  }
 }
}
async function refresh(){
 if(loading||saving)return;
 loading=true;
 try{const data=await request();if(!saving)updateDashboard(data)}
 catch{$('questionnaire-status').textContent='인터뷰 기록을 불러오지 못했어요.'}
 finally{loading=false}
}

function rankControl(question,value){
 const order=Array.isArray(value)?[...value]:[];
 const group=document.createElement('div');
 group.id='interview-cards';
 const buttons=question.options.map(option=>{
  const button=document.createElement('button');
  button.type='button';button.className='btn-secondary';
  const name=document.createElement('span'),rank=document.createElement('strong');
  name.textContent=option;button.append(name,rank);
  button.onclick=()=>{
   const index=order.indexOf(option);
   if(index===-1)order.push(option);else order.splice(index,1);
   update();
  };
  group.append(button);
  return {button,rank,option};
 });
 function update(){
  for(const {button,rank,option} of buttons){
   const position=order.indexOf(option)+1;
   button.setAttribute('aria-pressed',String(position>0));
   rank.textContent=position?position+'위':'';
  }
 }
 update();
 return {element:group,value:()=>[...order]};
}
function renderFields(questions,answers,recordings={}){
 releaseAudio();
 fields.replaceChildren();
 editing.rows=questions.map(question=>{
  const field=document.createElement('fieldset'),legend=document.createElement('legend'),id=document.createElement('span');
  id.className='interview-id';id.textContent=question.id;
  legend.append(id,document.createTextNode(question.label));field.append(legend);
  const value=question.trial_id?answers[question.id]?.[question.trial_id]:answers[question.id];
  if(question.hint||question.trial_id){
   const hint=document.createElement('p');
   hint.className='muted';
   hint.textContent=[question.trial_id?profileName(question.profile):'',question.elapsed_s==null?'':'주행 '+question.elapsed_s+'초',question.hint].filter(Boolean).join(', ');
   field.append(hint);
  }
  let read;
  if(question.kind==='rank'){
   const control=rankControl(question,value);
   field.append(control.element);read=control.value;
  }else if(question.kind==='yesno'){
   for(const [option,label] of [['yes','예'],['no','아니오']]){
    const choice=document.createElement('label'),input=document.createElement('input');
    input.type='radio';input.name=question.id;input.value=option;input.checked=value===option;
    choice.append(input,document.createTextNode(label));field.append(choice);
    input.onchange=updateConditions;
   }
   read=()=>field.querySelector('input:checked')?.value;
  }else if(question.kind==='seconds'){
   const label=document.createElement('label'),input=document.createElement('input');
   input.type='number';input.min='0';input.step='any';input.value=value??'';
   label.append(document.createTextNode('주행 시간(초)'),input);field.append(label);
   read=()=>input.value===''?undefined:input.valueAsNumber;
  }else{
   const input=document.createElement('textarea');
   input.rows=3;input.maxLength=1000;input.value=value??'';
   input.setAttribute('aria-label',question.label);field.append(input);
   read=()=>input.value.trim();
  }
  const media=document.createElement('div'),show=document.createElement('button'),listen=document.createElement('button'),audio=document.createElement('audio');
  media.className='interview-media';
  show.type=listen.type='button';show.className=listen.className='btn-secondary';
  show.textContent='질문 띄우기';listen.textContent='녹음 듣기';
  show.setAttribute('aria-pressed',String(Boolean(activeQuestion&&sameQuestion(activeQuestion.question,question))));
  show.disabled=changingQuestion;
  const recording=question.trial_id?recordings[question.id]?.[question.trial_id]:recordings[question.id];
  listen.hidden=!recording;listen.title=recording?.file_name||'';
  audio.controls=true;audio.hidden=true;
  media.append(show,listen,audio);field.append(media);
  fields.append(field);
  const row={question,field,read,show,listen,audio};
  show.onclick=()=>showQuestion(row);
  listen.onclick=()=>listenToRecording(row);
  return row;
 });
 updateConditions();
}
function updateConditions(){
 const wants=editing.rows.find(row=>row.question.id==='X3a')?.read()==='yes';
 for(const {question,field} of editing.rows){
  if(question.when!=='wanted')continue;
  field.hidden=field.disabled=!wants;
  if(!wants&&activeQuestion&&sameQuestion(activeQuestion.question,question))dismissQuestion();
 }
}
function readAnswers(validate=true){
 const result={};
 for(const {question,field,read} of editing.rows){
  if(field.hidden)continue;
  const value=read();
  if(value===undefined||value===''||(Array.isArray(value)&&!value.length))continue;
  if(validate&&question.kind==='rank'&&value.length!==question.options.length)throw Error('카드 3장의 순위를 모두 정해 주세요.');
  if(question.trial_id)(result[question.id]??={})[question.trial_id]=value;
  else result[question.id]=value;
 }
 return result;
}
function openInterview(id=null){
 const round=dashboard.trials.find(t=>t.id===id);
 const source=round?{questions:round.schema.questions,record:round.record}:dashboard.closing;
 editing={owner:dashboard.owner,id,rows:[]};
 $('interview-title').textContent=round?roundName(round)+' 인터뷰':'녹화 인터뷰';
 status.textContent='';
 const display=dashboard.display;
 if(!activeQuestion&&display?.trial_id===id){
  const question=source.questions.find(q=>q.id===display.question_id&&q.trial_id===display.question_trial_id);
  if(question)activeQuestion={owner:editing.owner,question,editor:editing,presentationId:display.presentation_id};
 }
 renderFields(source.questions,source.record?.answers||{},source.record?.recordings);
 updateRecordingState(activeQuestion?'질문 표시 중':'');
 dialog.showModal();
}
closing.onclick=()=>openInterview();
function endInterview(){
 editing=null;
 releaseAudio();
 dismissQuestion();
 if(dialog.open)dialog.close();
}
$('close-interview').onclick=endInterview;
dialog.addEventListener('cancel',event=>{event.preventDefault();endInterview()});
dialog.addEventListener('close',()=>{if(editing&&!dialog.open)endInterview()});
form.onsubmit=async event=>{
 event.preventDefault();
 if(!editing||saving)return;
 const current=editing,submit=form.querySelector('button[type=submit]');
 saving=true;submit.disabled=true;
 try{
  const answers=readAnswers();
  const data=await request({
   owner:current.owner,action:current.id?'save-round':'save-closing',trial_id:current.id,answers
  });
  saving=false;updateDashboard(data);
  if(editing===current)status.textContent='저장했어요.';
 }catch(e){if(editing===current)status.textContent=e.message}
 finally{saving=false;submit.disabled=false}
};
startFinal.onclick=async()=>{
 if(!dashboard||saving)return;
 saving=true;startFinal.disabled=true;
 try{
  const data=await request({owner:dashboard.owner,action:'start-final'});
  saving=false;updateDashboard(data);
 }catch(e){
  $('final-status').textContent=e.message;
  startFinal.disabled=false;
 }finally{saving=false}
};
refresh();
setInterval(refresh,3000);
})();
