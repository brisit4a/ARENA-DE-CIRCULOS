const WebSocket=require('ws');
const URL='ws://localhost:8791/ws';
function cli(name){return new Promise(r=>{const ws=new WebSocket(URL);const c={ws,name,msgs:[],id:null};
 ws.on('message',d=>{const m=JSON.parse(d);c.msgs.push(m);if(m.t==='welcome')c.id=m.id;});
 ws.on('open',()=>r(c));});}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const send=(c,o)=>c.ws.send(JSON.stringify(o));
const last=(c,t)=>[...c.msgs].reverse().find(m=>m.t===t);
let fails=0;const ok=(cond,msg)=>{console.log((cond?'OK  ':'FAIL')+' '+msg);if(!cond)fails++;};
(async()=>{
 const A=await cli('A'),B=await cli('B'),C=await cli('C'),D=await cli('D');
 send(A,{t:'create',room:'',name:'Ana',ch:'negro',pub:false,mode:'ffa',uid:'uA'});await sleep(100);
 const w=last(A,'welcome');ok(w&&w.host&&w.room.length===5,'crear sala privada -> welcome host '+(w&&w.room));
 send(B,{t:'join',room:w.room.toLowerCase(),name:'Beto',ch:'rojo',uid:'uB'});await sleep(100);
 ok(last(B,'welcome')&&!last(B,'welcome').host&&last(B,'welcome').players.length===2,'unirse por código (minúsculas)');
 ok(last(A,'players')&&last(A,'players').players.length===2&&last(A,'players').joins[0]===B.id,'host recibe players+joins');
 send(C,{t:'join',room:'ZZZZZ',name:'X',uid:'uC'});await sleep(80);
 ok(last(C,'error')&&/No existe/.test(last(C,'error').msg),'sala inexistente -> error');
 send(A,{t:'sig',to:'nadie',d:{}}); send(B,{t:'sig',to:A.id,d:{kind:'ice'}});await sleep(80);
 ok(last(A,'sig')&&last(A,'sig').from===B.id,'señalización WebRTC');
 send(A,{t:'start',map:'medium',mode:'ffa'});await sleep(80);
 ok(last(B,'start')&&last(B,'start').map==='medium','start llega al cliente');
 send(B,{t:'in',d:{mx:1,my:0,s:1}});await sleep(60);
 ok(last(A,'in')&&last(A,'in').id===B.id,'input cliente->host');
 send(A,{t:'snap',d:{x:1}});await sleep(60);
 ok(last(B,'snap')&&last(B,'snap').d.x===1,'snapshot host->cliente');
 send(A,{t:'snap',only:['nadie'],d:{x:2}});await sleep(60);
 ok(last(B,'snap').d.x===1,'snapshot con only filtra');
 send(B,{t:'chat',d:{s:'hola'}});send(B,{t:'ping',ts:5});await sleep(60);
 ok(last(A,'chat')&&last(A,'chat').n==='Beto'&&last(B,'pong').ts===5,'chat y ping');
 send(C,{t:'join',room:w.room,name:'Cami',uid:'uC'});await sleep(80);
 ok(last(C,'welcome')&&last(C,'welcome').started,'entrar a partida en curso -> started');
 // host se va con partida empezada -> hostAway, vuelve y recupera host
 A.ws.close();await sleep(120);
 ok(last(B,'hostAway'),'host ausente notificado');
 const A2=await cli('A2');send(A2,{t:'join',room:w.room,name:'Ana',ch:'negro',uid:'uA'});await sleep(100);
 ok(last(A2,'welcome')&&last(A2,'welcome').host&&last(A2,'welcome').resume,'host vuelve y reanuda como host');
 // salas rápidas
 const Q1=await cli('Q1'),Q2=await cli('Q2');
 send(Q1,{t:'quick',name:'Q1',ch:'negro',uid:'q1'});await sleep(100);
 ok(last(Q1,'welcome')&&last(Q1,'welcome').host&&last(Q1,'welcome').pub,'rápida: crea sala pública');
 send(Q2,{t:'quick',name:'Q2',ch:'negro',uid:'q2'});await sleep(100);
 ok(last(Q2,'welcome')&&last(Q2,'welcome').room===last(Q1,'welcome').room&&!last(Q2,'welcome').host,'rápida: se une a la pública existente');
 await sleep(4500);
 ok(last(Q1,'autoStart'),'rápida: autoStart al host con 2 jugadores');
 // host sale antes de empezar -> sala se cierra
 send(D,{t:'create',room:'MISALA',name:'D',pub:false,uid:'uD'});await sleep(60);
 const E=await cli('E');send(E,{t:'join',room:'MISALA',name:'E',uid:'uE'});await sleep(60);
 send(D,{t:'leave'});await sleep(80);
 ok(last(E,'hostLeft'),'host sale sin empezar -> hostLeft');
 // 8 máximo
 const H=await cli('H');send(H,{t:'create',room:'LLENA',name:'H',uid:'h0'});await sleep(50);
 const extra=[];for(let i=1;i<=8;i++){const x=await cli('x'+i);send(x,{t:'join',room:'LLENA',name:'x'+i,uid:'x'+i});extra.push(x);}
 await sleep(200);
 ok(extra.filter(x=>last(x,'error')).length===1,'sala llena a los 8 (host + 7)');
 console.log(fails?('FALLOS: '+fails):'TODO OK');process.exit(fails?1:0);
})();
