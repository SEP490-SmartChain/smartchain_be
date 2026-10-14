/** Standalone development console. No token is embedded or persisted in browser storage. */
export const MOCK_CONSOLE = `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ORCA · Mock 3PL</title><style>body{font:16px system-ui;margin:40px auto;max-width:900px;padding:0 20px;background:#f5f7f8;color:#18232c}h1{margin-bottom:8px}form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;background:white;padding:24px;border:1px solid #dde4e8;border-radius:12px}label{display:grid;gap:7px}input,select,button{font:inherit;padding:10px;border:1px solid #bbc8ce;border-radius:6px}button{cursor:pointer}pre{padding:20px;background:white;white-space:pre-wrap;overflow:auto}aside{margin:20px 0}@media(max-width:600px){form{grid-template-columns:1fr}}</style>
<h1>Mock 3PL</h1><p>Điều khiển hãng mô phỏng trong dev/test. Các nhãn không dùng để bàn giao thật.</p>
<form id="profile"><label>Token điều khiển<input id="token" type="password" required autocomplete="off"></label>
<label>Scenario<input id="scenario" value="sprint4" pattern="[a-zA-Z0-9_-]{1,64}" required></label>
<label>Hãng<select id="carrier"><option>GHN</option><option>GHTK</option><option>VIETTEL_POST</option></select></label>
<label>Seed<input name="seed" type="number" min="1" max="2147483647" value="1" required></label>
<label>Tỷ lệ lỗi (0–1)<input name="errorRate" type="number" min="0" max="1" step="0.01" value="0" required></label>
<label>Tỷ lệ timeout (0–1)<input name="timeoutRate" type="number" min="0" max="1" step="0.01" value="0" required></label>
<label>Tỷ lệ hoàn (0–1)<input name="returnRate" type="number" min="0" max="1" step="0.01" value="0" required></label>
<label>Timeout<select name="timeoutStage"><option value="BEFORE_COMMIT">Trước khi tạo nhãn</option><option value="AFTER_COMMIT">Sau khi tạo nhãn</option></select></label>
<label>Độ trễ (ms)<input name="latencyMs" type="number" min="0" max="60000" value="0" required></label>
<label>Thời gian timeout (ms)<input name="timeoutMs" type="number" min="1" max="60000" value="15000" required></label>
<label>Khoảng tracking (ms)<input name="trackingIntervalMs" type="number" min="100" max="60000" value="1000" required></label>
<label>Phí mua hoàn (VND)<input name="returnFeeVnd" inputmode="numeric" pattern="[0-9]{1,14}" value="10000" required></label>
<label>Phí mua vận chuyển (VND)<input name="shippingFeeVnd" inputmode="numeric" pattern="[0-9]{1,14}" value="19000" required></label>
<button type="submit">Áp dụng profile</button><button id="load" type="button">Đọc profile đang áp dụng</button>
<button id="counters" type="button">Đọc bộ đếm request</button><button id="reset" type="button">Reset scenario</button></form>
<aside>Demo: chọn GHTK, tỷ lệ lỗi = 1, timeout = 0. Sau khi thử, đặt lại lỗi = 0. Reset chỉ xóa scenario đã chọn.</aside>
<pre id="output" aria-live="polite">Chưa gửi request.</pre><p><a href="/mock3pl/docs">Mở Swagger để tạo, tra cứu và hủy vận đơn</a></p>
<script>
const form=document.getElementById('profile'),out=document.getElementById('output');
function scenario(){return document.getElementById('scenario').value}
function carrier(){return document.getElementById('carrier').value}
async function request(path,method='GET',body){out.textContent='Đang gửi…';try{const response=await fetch('/mock3pl/v1/'+path,{method,headers:{'x-mock-token':document.getElementById('token').value,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const data=await response.json();out.textContent=JSON.stringify(data,null,2);if(!response.ok)throw new Error('HTTP '+response.status);return data}catch(error){out.textContent+='\\n'+error.message;throw error}}
form.addEventListener('submit',event=>{event.preventDefault();const body={};for(const [key,value] of new FormData(form)){body[key]=key==='timeoutStage'||key==='returnFeeVnd'||key==='shippingFeeVnd'?value:Number(value)}void request('carriers/'+carrier()+'/profile?scenarioId='+encodeURIComponent(scenario()),'PUT',body).catch(()=>{})});
document.getElementById('load').onclick=()=>{void request('carriers/'+carrier()+'/profile?scenarioId='+encodeURIComponent(scenario())).then(profile=>{for(const [key,value] of Object.entries(profile)){const field=form.elements.namedItem(key);if(field)field.value=String(value)}}).catch(()=>{})};
document.getElementById('counters').onclick=()=>{void request('counters?scenarioId='+encodeURIComponent(scenario())).catch(()=>{})};
document.getElementById('reset').onclick=()=>{if(confirm('Xóa dữ liệu mock của scenario '+scenario()+'?'))void request('reset','POST',{scenarioId:scenario()}).catch(()=>{})};
</script></html>`;
