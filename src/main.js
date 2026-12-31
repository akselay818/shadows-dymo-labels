import './style.css';
import JsBarcode from 'jsbarcode';
import { requestPrinter } from '@thermal-label/labelwriter-web';
import { MEDIA } from '@thermal-label/labelwriter-core';

// DYMO 30336: 54 mm across printer head, 25 mm feed direction, @ 300 dpi.
const W = 638, H = 295;
const els = Object.fromEntries(['rectStyle','bookAuthor','bookFormat','name','price','qty','sku','brand','labelTextSize','nameFontSize','nameFontValue','nameFontActual','nameFontInput','increaseNameFont','decreaseNameFont','resetNameFont','connect','print','status','png','labelCanvas','labelPreview','fullSizePreview','priceFontSize','priceFontValue','barcodeWidth','barcodeHeight','barcodeHeightValue','barcodeFit'].map(id=>[id,document.getElementById(id)]));
const ctx = els.labelCanvas.getContext('2d',{willReadFrequently:true});
// Square's CSV is loaded only into this browser tab. No Square credentials or write access.
const sq = Object.fromEntries(['squareFile','squareStatus','squareSearch','squareItem','useSquare'].map(id=>[id,document.getElementById(id)]));
let squareRows = [], visibleSquareRows = [];
const showSquareStatus = message => {sq.squareStatus.textContent=message;};
// RFC 4180-style CSV parser: handles quoted commas, escaped quotes and embedded newlines.
function parseCsv(text){
 const rows=[]; let fields=[], field='', quoted=false;
 text=text.replace(/^\uFEFF/,'');
 for(let i=0;i<text.length;i++){
  const ch=text[i];
  if(quoted){if(ch==='"'&&text[i+1]==='"'){field+='"';i++;}else if(ch==='"')quoted=false;else field+=ch;}
  else if(ch==='"'&&field==='')quoted=true;
  else if(ch===','){fields.push(field);field='';}
  else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&text[i+1]==='\n')i++;fields.push(field);field='';if(fields.some(v=>v.trim()))rows.push(fields);fields=[];}
  else field+=ch;
 }
 if(quoted)throw new Error('CSV has an unfinished quoted field.');
 fields.push(field);if(fields.some(v=>v.trim()))rows.push(fields);
 return rows;
}
function parseInventoryCsv(text){
 const rows=parseCsv(text);
 const clean=s=>String(s||'').trim().toLowerCase().replace(/\s+/g,' ');
 // Some Square templates contain instruction rows; locate the real table header.
 const headIndex=rows.findIndex(r=>{const h=r.map(clean);return (h.includes('title')&&h.includes('isbn'))||(h.includes('item name')&&h.includes('sku'));});
 if(headIndex<0)throw new Error('Choose an Omnibus report with Title, ISBN and Price columns.');
 const heads=rows[headIndex].map(clean);
 const col=(...names)=>heads.findIndex(h=>names.includes(h));
 const omnibus=heads.includes('title')&&heads.includes('isbn');
 const itemCol=col(omnibus?'title':'item name'), skuCol=col(omnibus?'isbn':'sku'), variationCol=col(omnibus?'format':'variation name');
 const authorCol=omnibus?col('author'):-1;
 const categoryCol=col('category','categories','reporting category');
 // Square exports may contain separate per-location current quantity columns.
 const exactOnHand=col('on hand');
 const stockCols=omnibus&&exactOnHand>=0?[exactOnHand]:heads.map((h,i)=>({h,i})).filter(x=>/^(current quantity|current stock|quantity on hand|on hand)(\s|$)/.test(x.h)).map(x=>x.i);
 const priceCol=heads.findIndex(h=>h==='price');
 const otherPriceCols=heads.map((h,i)=>({h,i})).filter(x=>/^price\s*[([]/.test(x.h)).map(x=>x.i);
 const priceCols=[priceCol,...otherPriceCols].filter(i=>i>=0);
 if(!priceCols.length)throw new Error('Could not find a Price column in the inventory CSV.');
 const result=[];
 for(const r of rows.slice(headIndex+1)){
  let name=(r[itemCol]||'').trim(), sku=(r[skuCol]||'').trim(), variation=variationCol<0?'':(r[variationCol]||'').trim();
  if(!name)continue;
  const author=(r[authorCol]||'').trim();
  if(!variation && /kindle|paperwhite|gen(eration)?\b|inch/i.test(author)) variation=author;
  const priceText=priceCols.map(i=>(r[i]||'').trim()).find(Boolean)||'';
  let amount=priceText.replace(/[$,]/g,'').trim();
  // Square can mark prices as variable; these are not safe to auto-fill.
  const usable=amount!==''&&/^\d+(?:\.\d{1,2})?$/.test(amount)&&Number.isFinite(Number(amount));
  const quantities=stockCols.map(i=>String(r[i]??'').replace(/,/g,'').trim());
  const knownQuantities=quantities.filter(v=>/^-?\d+(?:\.\d+)?$/.test(v));
  const stock=stockCols.length&&knownQuantities.length===stockCols.length?knownQuantities.reduce((n,v)=>n+Number(v),0):null;
  result.push({name,sku,variation,author,omnibus,price:usable?Number(amount).toFixed(2):'',rawPrice:priceText,category:categoryCol>=0?(r[categoryCol]||'').trim()||'Uncategorized':'Uncategorized',stock});
 }
 return result;
}
function drawSquareResults(){
 const q=sq.squareSearch.value.trim().toLowerCase();
 visibleSquareRows=squareRows.filter(r=>(r.name+' '+r.variation+' '+r.sku+' '+r.author).toLowerCase().includes(q)).slice(0,150);
 sq.squareItem.replaceChildren();
 if(!visibleSquareRows.length){let o=document.createElement('option');o.textContent='No matching items';sq.squareItem.add(o);sq.useSquare.disabled=true;return;}
 visibleSquareRows.forEach((r,i)=>{
  const o=document.createElement('option');o.value=String(i);
  o.textContent=[r.name,r.variation&&r.variation!=='Regular'?(' — '+r.variation):'',r.sku?' · '+r.sku:' · NO SKU',r.price?' · $'+r.price:' · NO PRICE', r.stock!==null?' · '+r.stock+' on hand':''].join('');
  sq.squareItem.add(o);
 });
 sq.squareItem.selectedIndex=0;sq.useSquare.disabled=false;
}
let importVersion = 0;
sq.squareFile.addEventListener('change',async()=>{
 const f=sq.squareFile.files?.[0];if(!f)return;
 const version = ++importVersion;
 showSquareStatus('Reading '+f.name+'…');
 sq.squareSearch.disabled=true;sq.squareItem.disabled=true;sq.useSquare.disabled=true;
 try{
  if(f.size>30*1024*1024)throw new Error('CSV is over 30 MB. Export a smaller, filtered inventory report.');
  const csv = await f.text();
  if (version !== importVersion) return;
  squareRows=parseInventoryCsv(csv);
  if(!squareRows.length)throw new Error('No inventory items found in the CSV.');
  sq.squareSearch.value='';sq.squareSearch.disabled=false;sq.squareItem.disabled=false;drawSquareResults();
  initializeBatch();
  showSquareStatus(`${squareRows.length} ${squareRows[0].omnibus?'Omnibus':'Square'} items loaded from ${f.name}. Data stays in this browser tab.`);
 }catch(e){if (version !== importVersion) return;visibleSquareRows=[];squareRows=[];sq.squareItem.replaceChildren();initializeBatch();showSquareStatus('Import failed: '+e.message);}
});
sq.squareSearch.addEventListener('input',drawSquareResults);
sq.squareItem.addEventListener('change',()=>{sq.useSquare.disabled=sq.squareItem.selectedIndex<0;});
sq.useSquare.addEventListener('click',()=>{
 const row=visibleSquareRows[sq.squareItem.selectedIndex];if(!row)return;
 const selection = new CustomEvent('square-product', {bubbles:true, cancelable:true, detail:row});
 if (!sq.useSquare.dispatchEvent(selection)) return;
 loadRectangle(row);
 const copies=stockCopies(row);
 els.qty.value=String(copies);
 render();
 const missing=[!row.sku&&'SKU',!row.price&&'price'].filter(Boolean);
 setStatus(missing.length?`Selected ${row.name}. Item is missing ${missing.join(' and ')}; enter before printing.`:`Selected ${row.name}. ${copies>500?'Stock exceeds the 500-label limit; reduce copies before printing.':copies>0?copies+' copies from stock; review before printing.':'No positive whole-number stock quantity; enter copies manually if needed.'}`);
});

let printer = null;
let batchBusy=false, singleBusy=false, stopRequested=false;
let valid = false;
const setStatus = text => { els.status.textContent = text; };
const money = raw => { const value=Number(raw); if(!Number.isFinite(value)||value<0||value>999999) throw new Error('Enter a valid nonnegative price.'); return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value); };
const getSku = () => {const sku=els.sku.value.trim();if(!sku||sku.length>32||!/^[\x20-\x7E]+$/.test(sku))throw new Error('SKU must contain 1–32 printable English letters, numbers, or symbols.');return sku;};
// Wrap product names into full-size lines instead of letting canvas silently
// compress a single line horizontally (fillText's maxWidth argument).
function wrapProductName(name, size, maxWidth) {
 ctx.font = `700 ${size}px Arial`;
 const lines = [];
 let line = '';
 for (const word of name.trim().split(/\s+/)) {
  const candidate = line ? line + ' ' + word : word;
  if (ctx.measureText(candidate).width <= maxWidth) { line = candidate; continue; }
  if (line) { lines.push(line); line = ''; }
  // Split rare extra-long strings rather than squeezing the text horizontally.
  let chunk = '';
  for (const char of word) {
   if (chunk && ctx.measureText(chunk + char).width > maxWidth) {
    lines.push(chunk); chunk = char;
   } else chunk += char;
  }
  line = chunk;
 }
 if (line) lines.push(line);
 return lines;
}
// Honor the slider exactly. We never reduce the user's requested font size.
// When the selected text cannot fit on the physical label, we visibly mark
// the shortened preview so that no print silently alters the name.
function titleLayout(name, requestedSize, branded) {
 const size = Math.max(16, Math.min(42, Math.round(requestedSize) || 28));
 const startY = branded ? 57 : 25;
 const maxBottom = 122; // Leave room for the price above the barcode.
 const lineHeight = Math.ceil(size * 1.12);
 const maxLines = Math.max(1, Math.floor((maxBottom-startY) / lineHeight));
 const lines = wrapProductName(name, size, W-50);
 const shortened = lines.length > maxLines;
 const visibleLines = lines.slice(0,maxLines);
 if(shortened){
  // Ellipsis belongs to the visible preview and printed result.
  let last = visibleLines[maxLines-1];
  ctx.font=`700 ${size}px Arial`;
  const suffix='…';
  while(last && ctx.measureText(last+suffix).width > W-50) last=last.slice(0,-1);
  visibleLines[maxLines-1]=last.trimEnd()+suffix;
 }
 return {size, lines:visibleLines, shortened, startY, lineHeight};
}
function fitText(text,maxPx,maxWidth,weight='700',font='Arial') {
 let size=maxPx;
 do {ctx.font=`${weight} ${size}px ${font}`;if(ctx.measureText(text).width<=maxWidth)break;size-=2;}while(size>17);
 return size;
}
function barcodeCanvas(sku, requestedWidth, height) {
 const out=document.createElement('canvas');
 const options={format:'CODE128',height,margin:0,displayValue:false,background:'#ffffff',lineColor:'#000000'};
 // Measure the encoded symbol first, then draw whole-dot modules with quiet zones.
 JsBarcode(out,sku,{...options,width:1});
 const moduleWidth=Math.min(requestedWidth,Math.floor(W/(out.width+20)));
 if (moduleWidth < 1) throw new Error('This SKU is too long for the barcode area.');
 if (moduleWidth > 1) JsBarcode(out,sku,{...options,width:moduleWidth});
 return {image:out,moduleWidth};
}
function loadRectangle(row){
 els.name.value=row.omnibus ? row.name : labelName(row);
 els.bookFormat.value=row.omnibus ? row.variation : '';
 els.bookAuthor.value=row.author===row.variation ? '' : row.author;
 els.sku.value=row.sku;
 els.price.value=row.price;
}
const bookSizes={compact:{name:26,price:25,sku:17},standard:{name:33,price:29,sku:20}};
const presets=()=>els.rectStyle.value==='book'?bookSizes:textSizes;
const textSizes = {
 compact: {name: 22, price: 43, brand: 16, sku: 13},
 standard: {name: 28, price: 65, brand: 19, sku: 16},
};

function labelTypography() {
 return {
  branded:els.brand.checked,
  book:els.rectStyle.value==='book',
  ...presets()[els.labelTextSize.value],
  name: Number(els.nameFontSize.value),
  price: Number(els.priceFontSize.value),
  barcodeWidth: Number(els.barcodeWidth.value),
  barcodeHeight: Number(els.barcodeHeight.value),
 };
}

function drawBook(name,sku,price,type,author,binding){
 // Compensate for rightward registration on the DYMO 30336 roll.
 const inset=5, width=W-inset-54;
 const center=Math.floor(inset+width/2);
 ctx.fillStyle='#000';
 ctx.textAlign='left';
 ctx.textBaseline='middle';
 function line(value,y,size){
  if(!value)return;
  const px=fitText(value,size,width,'400');
  ctx.font=px+'px Arial';
  ctx.fillText(value,inset,y,width);
 }
 // Reserve a separate band for the author, then fit up to two title lines.
 const available=author?44:79;
 let size=type.name, lines;
 for(;size>=16;size--){
  lines=wrapProductName(name,size,width);
  if(lines.length<=2 && lines.length*size*1.12<=available)break;
 }
 if(size<16)throw Error('Shorten the title to fit the book label.');
 ctx.font='700 '+size+'px Arial';
 lines.forEach((part,i)=>ctx.fillText(part,inset,8+size*.54+i*size*1.12,width));
 els.nameFontActual.textContent='Printed title: '+size+' px · '+lines.length+' line'+(lines.length===1?'':'s')+' · full title fits';
 els.nameFontActual.style.color='';
 line(author,64,24);
 const bar=barcodeCanvas(sku,type.barcodeWidth,type.barcodeHeight);
 ctx.drawImage(bar.image,Math.max(0,Math.floor(center-bar.image.width/2)),166-bar.image.height);
 els.barcodeFit.textContent=bar.moduleWidth<type.barcodeWidth?'Narrower bars used to fit the full code.':'';
 ctx.textAlign='center';
 ctx.font=type.sku+'px Arial';
 ctx.fillText(sku,center,180,width);
 ctx.textAlign='left';
 ctx.font='700 '+type.price+'px Arial';
 ctx.fillText(price,inset,220,width);
 line(binding,type.branded ? 249 : 256,24);
 if(type.branded){
  ctx.font='700 20px Arial';
  ctx.fillText('SHADOWS & SWEETHEARTS',inset,binding ? 275 : 249,width);
 }
}
function render(typography = labelTypography()){
 ctx.fillStyle='#ffffff';ctx.fillRect(0,0,W,H);
 try{
  const sku=getSku(), price=money(els.price.value);
  let name=els.name.value.trim();if(!name)throw new Error('Enter a product name.');
  ctx.fillStyle='#111111';ctx.textAlign='left';ctx.textBaseline='middle';
  if(typography.book){
   drawBook(name,sku,price,typography,els.bookAuthor.value.trim(),els.bookFormat.value.trim());
  }else{
  if(els.bookFormat.value.trim())name+=' — '+els.bookFormat.value.trim();
  if(els.brand.checked){ctx.font=`700 ${typography.brand}px Arial`;ctx.fillText('SHADOWS & SWEETHEARTS',25,29);ctx.fillRect(25,44,W-50,2);}
  const title=titleLayout(name,typography.name,els.brand.checked);
  ctx.font=`700 ${title.size}px Arial`;
  ctx.textBaseline='top';
  title.lines.forEach((line,i)=>ctx.fillText(line,25,title.startY+i*title.lineHeight));
  ctx.textBaseline='middle';
  if (els.nameFontActual) {
   els.nameFontActual.textContent = `Printed name: ${title.size} px · ${title.lines.length} line${title.lines.length===1?'':'s'}` +
    (title.shortened ? ' · TITLE SHORTENED TO FIT (choose a smaller size or a shorter name)' : ' · full title fits');
   els.nameFontActual.style.color = title.shortened ? '#a31b26' : '';
  }
  const priceSize=fitText(price,typography.price,W-50,'800');
  ctx.textAlign='center';
  ctx.font=`800 ${priceSize}px Arial`;ctx.fillText(price,W/2,151);
  const bar=barcodeCanvas(sku,typography.barcodeWidth,typography.barcodeHeight);
  ctx.drawImage(bar.image,Math.floor((W-bar.image.width)/2),188);
  els.barcodeFit.textContent=bar.moduleWidth < typography.barcodeWidth
   ? 'This SKU needs narrower bars to fit the label.'
   : '';
  ctx.fillStyle='#444';ctx.font=`${typography.sku}px Arial`;ctx.fillText('SKU  '+sku,W/2,274,W-50);
  }
  valid=true;
  if(printer && !singleBusy && !batchBusy) els.print.disabled=false;
  return true;
 }catch(error){valid=false;els.print.disabled=true;if(els.nameFontActual)els.nameFontActual.textContent='Preview error — check product name, price and SKU.';ctx.fillStyle='#7d2128';ctx.font='20px Arial';ctx.fillText(error.message.slice(0,50),24,230);setStatus(error.message);return false;}
}
function sameMedia(m){if(!m)return false;let a=Number(m.widthMm),b=Number(m.heightMm);if(!Number.isFinite(a)||!Number.isFinite(b))return false;return Math.abs(Math.max(a,b)-54)<2.5&&Math.abs(Math.min(a,b)-25)<2.5;}
function selectedMedia(){return Object.values(MEDIA).find(m=>m && sameMedia(m));}
async function connect(){
 if (els.connect.disabled) return;
 if (printer) {
  els.connect.disabled = true;
  els.print.disabled = true;
  const connected = printer;
  printer = null;
  updateBatchControls();
  try { await connected.close(); }
  catch (error) { setStatus('Could not release the printer: '+(error?.message||error)); }
  finally {
   els.connect.textContent = 'Connect DYMO 550';
   els.connect.disabled = false;
  }
  if (!els.status.textContent.startsWith('Could not release')) setStatus('Disconnected. Click Connect DYMO 550 to select it again.');
  return;
 }
 els.connect.disabled = true;
 els.print.disabled = true;
 setStatus('Select your DYMO LabelWriter 550 in the Chrome USB picker.');
 let candidate;
 try{
  // Open the picker directly from the click so Chrome retains user activation.
  candidate = await requestPrinter({filters:[{vendorId:0x0922,productId:0x0028}]});
  const status = await candidate.getStatus();
  if(!status.ready)throw new Error('DYMO is connected but not ready. Check paper and lights. '+(status.errors?.map(x=>x.message||x.code||x).join(', ')||''));
  if(status.mediaLoaded===false)throw new Error('No labels detected. Insert genuine DYMO 30336 roll.');
  if(status.detectedMedia && !sameMedia(status.detectedMedia))throw new Error('Loaded label size does not match 30336 (25 × 54 mm). Change the roll before printing.');
  printer = candidate;
  els.connect.textContent='Disconnect DYMO';
  setStatus('Connected and ready. Confirm you loaded genuine DYMO 30336 labels, then print one test label.');
  els.print.disabled=!valid;
 }catch(error){
  if(candidate){try{await candidate.close();}catch{}}
  printer = null;
  els.connect.textContent = 'Connect DYMO 550';
  const message = error?.name === 'NotFoundError'
   ? 'No printer selected. Check the USB cable, then click Connect and choose the DYMO 550.'
   : 'Connection problem: '+(error?.message||error);
  setStatus(message);
 }
 finally{els.connect.disabled=false;updateBatchControls();}
}
function labelRaster() {
 const {data} = ctx.getImageData(0,0,W,H);
 return {width:W,height:H,data:new Uint8Array(data)};
}
async function print(){
 if(!printer||batchBusy||singleBusy||!render())return;
 const count=Number(els.qty.value);
 if(!Number.isInteger(count)||count<1||count>500){setStatus('Copies must be between 1 and 500.');return;}
 if(count>20&&!window.confirm(`Print ${count} labels? Check the loaded roll first.`))return;
 const image=labelRaster();
 singleBusy=true;
 updateBatchControls();
 els.print.disabled=true;
 try{
  const st=await printer.getStatus();
  if(!st.ready||st.mediaLoaded===false)throw new Error('Printer not ready or labels absent.');
  if(st.detectedMedia&&!sameMedia(st.detectedMedia))throw new Error('Loaded labels do not match 30336; printing cancelled.');
  const media=selectedMedia();
  if(!media)throw new Error('Driver package has no 30336 media definition.');
  for(let i=0;i<count;i++){
   setStatus(`Printing ${i+1} of ${count}…`);
   await printer.print(image,media);
  }
  setStatus(`Sent ${count} label${count===1?'':'s'} to DYMO. Check the physical result, including barcode scanning.`);
 }catch(e){setStatus('Printing failed: '+(e?.message||e)+' — reconnect if needed, then retry one label.');}
 finally{singleBusy=false;els.connect.disabled=false;els.print.disabled=!valid||!printer;updateBatchControls();}
}
// All size controls use one source of truth, and every change redraws the
// same canvas that is sent to the DYMO printer (single and batch).
function setNameFontSize(next) {
 const parsed=Number(next);
 if (!Number.isFinite(parsed)) return;
 const size=Math.max(16,Math.min(42,Math.round(parsed)));
 els.nameFontSize.value=String(size);
 els.nameFontInput.value=String(size);
 els.nameFontValue.textContent=String(size);
 render();
}
els.nameFontSize.addEventListener('input',()=>setNameFontSize(els.nameFontSize.value));
els.nameFontSize.addEventListener('change',()=>setNameFontSize(els.nameFontSize.value));
els.nameFontInput.addEventListener('input',()=>{
 if(els.nameFontInput.value && els.nameFontInput.validity.valid) setNameFontSize(els.nameFontInput.value);
});
els.nameFontInput.addEventListener('change',()=>setNameFontSize(els.nameFontInput.value||presets()[els.labelTextSize.value].name));
els.increaseNameFont.addEventListener('click',()=>setNameFontSize(Number(els.nameFontSize.value)+1));
els.decreaseNameFont.addEventListener('click',()=>setNameFontSize(Number(els.nameFontSize.value)-1));
els.resetNameFont.addEventListener('click',()=>setNameFontSize(presets()[els.labelTextSize.value].name));
els.fullSizePreview.addEventListener('change',()=>els.labelPreview.classList.toggle('full-size',els.fullSizePreview.checked));
els.connect.addEventListener('click',connect);
els.print.addEventListener('click',print);
for(const k of ['name','price','sku','brand','bookAuthor','bookFormat'])els[k].addEventListener('input',()=>{render();if(valid&&!printer)setStatus('Preview ready. Click Connect DYMO 550 to enable printing.');});
els.png.addEventListener('click',()=>{if(!render())return;const link=document.createElement('a');link.download='shadows-sweethearts-30336-label.png';link.href=els.labelCanvas.toDataURL('image/png');link.click();});
function updateSizeOutputs() {
 els.priceFontValue.textContent=els.priceFontSize.value;
 els.barcodeHeightValue.textContent=els.barcodeHeight.value;
}
for (const field of [els.priceFontSize,els.barcodeWidth,els.barcodeHeight]) {
 field.addEventListener('input',()=>{
  updateSizeOutputs();
  render();
 });
}
els.rectStyle.onchange=()=>{
 const book=els.rectStyle.value==='book';
 document.getElementById('bookFields').hidden=!book;
 els.priceFontSize.max=book?34:68;
 els.barcodeHeight.value=book?74:52;
 els.barcodeWidth.value=book?3:2;
 els.labelTextSize.value=book?'standard':'compact';
 els.labelTextSize.dispatchEvent(new Event('change'));
};
els.labelTextSize.addEventListener('change',()=>{
 const typography=presets()[els.labelTextSize.value];
 els.priceFontSize.value=String(typography.price);
 updateSizeOutputs();
 setNameFontSize(typography.name);
});
updateSizeOutputs();
// Prefill a single book for review only. Never connect or print from a link.
function prefillBookLabel() {
 const params = new URLSearchParams(location.search);
 const name = params.get('book')?.trim();
 const sku = params.get('sku')?.trim();
 const price = params.get('price');
 if (!name || name.length > 150 || !/^[A-Za-z0-9_-]{1,32}$/.test(sku || '') ||
     !/^\d{1,5}(\.\d{1,2})?$/.test(price || '')) return;
 els.rectStyle.value = 'book';
 loadRectangle({omnibus:true, name, sku, price,
  author:(params.get('author') || '').slice(0,100),
  variation:(params.get('format') || '').slice(0,80)});
 els.qty.value = '1';
}
prefillBookLabel();
setNameFontSize(presets()[els.labelTextSize.value].name);
setStatus('Preview ready. Connect DYMO 550 to print.');
if(!navigator.usb){setStatus('Chrome WebUSB is unavailable. Open the hosted HTTPS site in Chrome on the Chromebook.');els.connect.disabled=true;}


// Batch queue uses the same validated canvas renderer and the same printer.print path
// as the already-working single-label printer. It makes no Square API calls.
const b=Object.fromEntries(['batchCategory','batchSearch','stockOnly','batchStockHelp','batchSelect','batchClear','batchCopies','batchApplyCopies','batchRows','batchSummary','batchPrint','batchStop','batchStatus'].map(id=>[id,document.getElementById(id)]));
const queues = {rectangle:new Map(),circle:new Map(),sleeve:new Map(),logo:new Map()};
const overrides = {rectangle:new Map(),circle:new Map(),sleeve:new Map(),logo:new Map()};
// An unknown, zero, negative or fractional quantity must never create an automatic label.
function stockCopies(row){return Number.isSafeInteger(row.stock)&&row.stock>0?row.stock:0;}
const rowLimit=()=>format==='logo'?20:500;
const defaultCopies=(i)=>overrides[format].get(i)??(format==='logo'?(Number(b.batchCopies.value)||1):stockCopies(squareRows[i]));
els.qty.max='500';els.qty.min='0';
let format='rectangle', selections=queues.rectangle;
document.addEventListener('label-format',event=>{
 format=event.detail;
 selections=queues[format];
 b.batchStop.hidden=format!=='rectangle';
 b.batchCopies.max=String(rowLimit());
 if(Number(b.batchCopies.value)>rowLimit())b.batchCopies.value='1';
 updateStockHelp();
 batchStatus(format==='rectangle' ? (printer?'DYMO connected.':'Connect DYMO 550 in Product details before batch printing.') :
  format==='logo'?'Each copy prints the same packaging logo.':'Print at actual size with margins and headers off.');
 renderBatchRows();
});
 // index in imported Square CSV => copies

const batchStatus = text=>{b.batchStatus.textContent=text;};
const printable = row=>!!row && !!row.sku && row.sku.length<=32 && /^[\x20-\x7e]+$/.test(row.sku) && row.price!=='' && Number.isFinite(Number(row.price)) && Number(row.price)>=0 && Number(row.price)<=999999;
const labelName = row=>row.variation && row.variation.toLowerCase()!=='regular'?`${row.name} — ${row.variation}`:row.name;
function filteredBatchIndices(){
 const cat=b.batchCategory.value, q=b.batchSearch.value.trim().toLowerCase();
 return squareRows.map((row,i)=>({row,i})).filter(({row})=>
  (cat==='*'||row.category===cat) &&
  (!b.stockOnly.checked || (row.stock!==null && row.stock>0)) &&
  (row.name+' '+row.variation+' '+row.sku+' '+row.author).toLowerCase().includes(q)).map(x=>x.i);
}
function initializeBatch(){
 Object.values(queues).forEach(queue=>queue.clear());Object.values(overrides).forEach(queue=>queue.clear());b.batchSearch.value='';b.stockOnly.checked=false;
 const categories=[...new Set(squareRows.map(x=>x.category))].sort((a,c)=>a.localeCompare(c));
 b.batchCategory.replaceChildren();
 for(const [value,label] of [['*','All categories'],...categories.map(c=>[c,c])]){
  const option=document.createElement('option');option.value=value;option.textContent=label;b.batchCategory.add(option);
 }
 const hasStock=squareRows.some(row=>row.stock!==null);
 b.stockOnly.disabled=!hasStock;
 updateStockHelp();
 b.batchCategory.disabled=b.batchSearch.disabled=b.batchSelect.disabled=b.batchClear.disabled=b.batchApplyCopies.disabled=!squareRows.length;
 renderBatchRows();
}
function updateStockHelp(){
 b.batchStockHelp.textContent=format==='logo'?'Packaging sticker copies are manual.':squareRows.some(row=>row.stock!==null)?'Copies default to On hand. Zero, unknown or non-whole stock defaults to 0. Edit a row to override and select it; 0 removes it. Only in stock filters the list.':'No readable stock quantities found. Enter copies manually for each product.';
}
function updateBatchControls(){
 const total=[...selections.values()].reduce((a,c)=>a+c,0);
 b.batchSummary.textContent=`${selections.size} products selected · ${total} labels${total>500?' — over 500-label limit':''}`;
 b.batchPrint.disabled=(format==="rectangle" && (!printer||els.connect.disabled))||!selections.size||total<1||total>500||[...selections.values()].some(n=>!Number.isInteger(n)||n<1||n>rowLimit())||batchBusy||singleBusy;
 if (printer) els.connect.disabled = batchBusy || singleBusy;
 b.batchStop.disabled=!batchBusy;
 b.batchSelect.disabled=b.batchClear.disabled=b.batchApplyCopies.disabled=batchBusy||!squareRows.length;
 b.batchCategory.disabled=b.batchSearch.disabled=batchBusy||!squareRows.length;
 b.stockOnly.disabled=batchBusy||!squareRows.some(row=>row.stock!==null);
 b.batchCopies.disabled=batchBusy;
 b.batchRows.querySelectorAll('input').forEach(input=>input.disabled=batchBusy||input.dataset.invalid==='true');
}
function renderBatchRows(){
 b.batchRows.replaceChildren();
 const indices=filteredBatchIndices();
 const visible=indices.slice(0,400);
 if(!visible.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=4;td.textContent='No matching products.';tr.append(td);b.batchRows.append(tr);}
 for(const i of visible){
  const row=squareRows[i], ok=printable(row);
  const tr=document.createElement('tr');if(!ok)tr.className='invalid';
  const checktd=document.createElement('td'),check=document.createElement('input');check.type='checkbox';check.checked=selections.has(i);check.dataset.invalid=String(!ok);
  check.setAttribute('aria-label','Select '+labelName(row));
  check.addEventListener('change',()=>{if(check.checked){const n=defaultCopies(i);if(n>0)selections.set(i,n);else batchStatus('Enter a positive copy quantity to select an item with no stock.');}else selections.delete(i);renderBatchRows();});checktd.append(check);
  const nametd=document.createElement('td'),main=document.createElement('span'),sub=document.createElement('small');main.textContent=labelName(row);
  if(format!=='logo'){
   const view=document.createElement('button');
   view.type='button';view.className='view-item';view.textContent='Preview';
   view.onclick=()=>format==='rectangle'?(loadRectangle(row),render(),els.labelCanvas.scrollIntoView({block:'center'})):document.dispatchEvent(new CustomEvent('preview-row',{detail:row}));
   main.append(view);
  }sub.textContent=(row.sku||'NO SKU')+' · '+row.category+(row.stock!==null?' · stock '+row.stock:'')+(!ok?' · missing/invalid SKU or price':'');nametd.append(main,sub);
  const pricetd=document.createElement('td');pricetd.textContent=row.price?'$'+row.price:'—';
  const copytd=document.createElement('td'),copies=document.createElement('input');copies.type='number';copies.min=format==='logo'?'1':'0';copies.max=String(rowLimit());copies.value=selections.get(i)??defaultCopies(i);copies.dataset.invalid=String(!ok);copies.setAttribute('aria-label','Copies for '+labelName(row));
  copies.addEventListener('change',()=>{const value=Number(copies.value);if(copies.value.trim()===''||!Number.isInteger(value)||value<(format==='logo'?1:0)||value>rowLimit()){copies.value=selections.get(i)??defaultCopies(i);batchStatus('Enter a whole number within the copy limit.');return;}overrides[format].set(i,value);if(format==='logo'){if(selections.has(i))selections.set(i,value);}else if(value===0)selections.delete(i);else selections.set(i,value);check.checked=selections.has(i);updateBatchControls();});copytd.append(copies);
  tr.append(checktd,nametd,pricetd,copytd);b.batchRows.append(tr);
 }
 if(indices.length>400){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=4;td.textContent=`Showing first 400 of ${indices.length} matching products. Narrow the search to view additional items. “Select all filtered” includes all matching valid items.`;tr.append(td);b.batchRows.append(tr);}
 updateBatchControls();
}
b.batchCategory.addEventListener('change',renderBatchRows);b.batchSearch.addEventListener('input',renderBatchRows);b.stockOnly.addEventListener('change',renderBatchRows);
b.batchSelect.addEventListener('click',()=>{for(const i of filteredBatchIndices()){if(!printable(squareRows[i])||selections.has(i))continue;const n=defaultCopies(i);if(Number.isSafeInteger(n)&&n>0&&(format!=='logo'||n<=rowLimit()))selections.set(i,n);}renderBatchRows();});
b.batchClear.addEventListener('click',()=>{selections.clear();overrides[format].clear();renderBatchRows();});
b.batchApplyCopies.addEventListener('click',()=>{const copies=Number(b.batchCopies.value);if(!Number.isInteger(copies)||copies<1||copies>rowLimit()){batchStatus(`Copies must be 1–${rowLimit()}.`);return;}for(const i of selections.keys()){selections.set(i,copies);overrides[format].set(i,copies);}renderBatchRows();});
b.batchStop.addEventListener('click',()=>{stopRequested=true;batchStatus('Stop requested; finishing the current label.');});
b.batchPrint.addEventListener('click',async()=>{
 if((format==='rectangle'&&!printer)||batchBusy||singleBusy)return;
 const queue=[...selections.entries()].map(([i,copies])=>({row:squareRows[i],copies}));
 const total=queue.reduce((a,x)=>a+x.copies,0);
 if(total<1||total>500){batchStatus('Choose 1–500 labels.');return;}
 if(queue.some(x=>!printable(x.row)||!Number.isInteger(x.copies)||x.copies<1||x.copies>rowLimit())){batchStatus('Selection has invalid product data or copies.');return;}
 if(format!=='rectangle'){
   document.dispatchEvent(new CustomEvent('print-queue',{detail:queue}));
   return;
 }
 if(!window.confirm(`Send ${total} labels for ${queue.length} products to your DYMO 550? Check the loaded 30336 roll first.`))return;
 const typography=labelTypography();
 batchBusy=true;stopRequested=false;els.print.disabled=true;updateBatchControls();
 const original=['name','price','sku','bookAuthor','bookFormat'].map(key=>[els[key],els[key].value]);let completed=0;
 try{
  const st=await printer.getStatus();if(!st.ready||st.mediaLoaded===false)throw new Error('Printer is not ready or labels are absent.');
  if(st.detectedMedia&&!sameMedia(st.detectedMedia))throw new Error('Loaded labels do not match 30336.');
  const media=selectedMedia();if(!media)throw new Error('Driver has no 30336 media definition.');
  outer: for(const item of queue){
   loadRectangle(item.row);
   if(!render(typography))throw new Error('Could not render '+labelName(item.row));
   const image=labelRaster();
   for(let copy=0;copy<item.copies;copy++){
    if(stopRequested)break outer;
    batchStatus(`Sending label ${completed+1} of ${total}: ${labelName(item.row)} (${copy+1}/${item.copies})`);
    await printer.print(image,media);completed++;
   }
  }
  batchStatus(stopRequested?`Stopped after ${completed} of ${total} labels sent. Check physical output before restarting.`:`Finished sending ${completed} labels to the DYMO. Verify the labels and scan a barcode.`);
 }catch(e){batchStatus(`Batch stopped after ${completed} of ${total} labels sent. ${e?.message||e} Check which labels printed before retrying.`);}
 finally{for(const [el,value] of original)el.value=value;batchBusy=false;els.connect.disabled=false;render();updateBatchControls();}
});
initializeBatch();

document.addEventListener('queue-ready',updateBatchControls);

// Blind Date wrapper backs use shipping stock via Chrome, independent of DYMO and postage.
function setupBlindDate() {
  const open = document.createElement('button');
  open.type = 'button';
  open.textContent = 'Blind Date · 4 × 6';
  open.setAttribute('aria-haspopup','dialog');
  document.getElementById('formats').append(open);
  const box = document.createElement('dialog');
  box.id = 'blindDate';
  box.setAttribute('aria-labelledby','bdHeading');
  box.innerHTML = `
    <style>
      #blindDate{width:min(940px,96vw);max-height:94dvh;border:1px solid #c2a460;border-radius:16px;color:#1a2d42;padding:clamp(14px,3vw,30px)}
      #blindDate::backdrop{background:#121521a8}
      #blindDate .bdGrid{display:grid;grid-template-columns:1fr minmax(290px,42%);gap:26px}
      #blindDate select,#blindDate textarea{width:100%;border:1px solid #c5c9cc;background:white;border-radius:7px;font:inherit;color:inherit;padding:10px}
      #blindDate .outline{margin:0}
      #blindDate .hint{margin:7px 0}
      #blindDate h2{margin:5px 0 12px}
      #blindDate .proof{background:#f5f2ea;padding:14px;border-radius:10px;align-self:start}
      #blindDate [role=alert]{color:#88192a;font-weight:600}
      @media(max-width:710px){#blindDate .bdGrid{grid-template-columns:minmax(0,1fr)}}
    </style>
    <button type="button" class="outline" style="float:right" id="bdClose">Close</button>
    <div class="eyebrow">SHADOWS &amp; SWEETHEARTS</div>
    <h2 id="bdHeading">Blind Date with a Book</h2>
    <div class="bdGrid"><div>
      <p class="hint">Keep the clues, spice rating and price on the belly band.</p>
      <label for="bdLayout">Wrapper label layout</label>
      <select id="bdLayout">
        <optgroup label="4 × 6 shipping labels">
          <option value="original">4 × 6 · Original portrait</option>
          <option value="wide">6 × 4 · Landscape</option>
          <option value="trim">5 × 3 · Trim to fit</option>
          <option value="split">Two 4 × 2 labels · Cut apart</option>
          <option value="center6">4 × 6 · Centered band</option>
        </optgroup>
        <optgroup label="Longer labels">
          <option value="center7">4 × 7 · Centered band</option>
          <option value="center8">4 × 8 · Centered band</option>
        </optgroup>
      </select>
      <p class="hint" id="bdGuide"></p>
      <label for="bdTheme">Collection</label><select id="bdTheme"><option value="Sweethearts">Sweethearts · Romance</option><option value="Red Flags">Red Flags · Dark Romance</option><option value="Alibis">Alibis · Thriller</option><option value="Spellbound">Spellbound · Romantasy</option></select>
      <div class="twocol"><div><label for="bdPages">Page count</label><input id="bdPages" inputmode="numeric" maxlength="4" placeholder="Write in"></div>
      <div><label for="bdSeries">Reading order</label><select id="bdSeries"><option value="">Write in</option><option>Standalone</option><option>Series</option><option>Book 1</option><option>Book 2</option><option>Book 3</option><option>Book 4+</option></select></div></div>
      <label for="bdNotes">Content notes</label><textarea id="bdNotes" rows="2" maxlength="156" placeholder="Leave blank for writing lines"></textarea>
      <label for="bdCode">Barcode · SKU or ISBN (optional)</label>
      <input id="bdCode" maxlength="32" placeholder="Scan or type a code" autocomplete="off">
      <button id="bdUse" class="outline" type="button" hidden>Use selected inventory code</button>
      <p class="hint">A searchable ISBN can reveal the title. Use a mystery SKU if you have one. A blank code leaves space for a sticker.</p>
      <div class="buttons"><button id="bdPrint" class="accent">Print 4 × 6</button><button id="bdPDF">Save PDF</button><button id="bdClear" class="outline">Clear book</button></div>
      <p role="alert" id="bdError"></p>
      <p id="bdPaper" class="hint"></p>
    </div><div class="proof"><canvas width="812" height="1218" aria-label="Thermal back label preview"></canvas></div></div>`;
  document.body.append(box);
  const el = key => box.querySelector('#bd'+key);
  const art = box.querySelector('canvas'), c = art.getContext('2d');
  const val = key => el(key).value.trim();
  // Static QR, error correction M, https://store.shadowsandsweethearts.com/
  const qr = '11111110000000110111001111111/10000010010011011010101000001/10111010001010110110001011101/10111010011110100011001011101/10111010001000110010001011101/10000010100100011011001000001/11111110101010101010101111111/00000000010000101101000000000/10010110101001100000110100000/10101101110100001110111001001/00001110100011000111010001110/10011101001111011010000000110/00000110110101100100001101011/10000101001001000111110000000/01011011011111101000110001111/01000000110001100110111011010/10001011110001101100110000010/00110101110000101000001101001/10101010110001000000101010011/00010000011011011110100000011/10110111010110101000111110100/00000000110101001101100010111/11111110001001101000101010010/10000010101011011010100011110/10111010010110101100111110000/10111010110100100111001011110/10111010001000101100000011101/10000010011011110101111010010/11111110111000010100100010010'.split('/');
  function line(x,y,u,v,w=2){
    c.lineWidth=w;c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.stroke();
  }
  function type(t,x,y,size,face='bold Arial',max=680){
    const [style,...family]=face.split(' ');
    c.font=style+' '+size+'px '+family.join(' ');
    c.textAlign='center';c.fillText(t,x,y,max);
  }
  // The preview is upright. Turn wide designs only at print/export time
  // so the printer always receives a four-inch-wide sheet at 203 dpi.
  const layouts = {
    original:[6,'Original portrait · Keep the clues, spice and price on the band.'],
    wide:[6,'Place below the band on a 6-inch-wide book. Rotate the printed sheet to read it.'],
    trim:[6,'Cut along the dashed outline for a 5 × 3 label. Rotate it and place below the band.'],
    split:[6,'Cut on both dashed lines. Place the top and bottom pieces on either side of the band. Discard the middle strip.'],
    center6:[6,'Compact · 1¼ in above and below the band. Keep notes short.'],
    center7:[7,'Roomy · 1¾ in above and below the band. Requires 4 × 7 stock.'],
    center8:[8,'Extra room · 2¼ in above and below the band. Requires 4 × 8 stock.']
  };
  const wide = () => ['wide','trim'].includes(val('Layout'));
  const stock = () => layouts[val('Layout')][0];
  function collectionMark(){
    if(val('Theme')==='Spellbound'){
      c.fill(new Path2D('M7 -21 A22 22 0 1 0 21 10 A19 19 0 0 1 7 -21 Z M12 -16 L15 -9 L22 -6 L15 -3 L12 4 L9 -3 L2 -6 L9 -9 Z'));
      return;
    }
    if(val('Theme')==='Alibis'){
      c.beginPath();c.arc(-5,-5,13,0,Math.PI*2);
      c.lineWidth=6;c.stroke();line(5,5,19,19,8);
      return;
    }
    const flags=val('Theme')==='Red Flags';
    c.fill(new Path2D(flags?'M-18 -22 L20 -22 L9 -10 L20 1 L-14 1 L-14 21 L-18 21 Z':'M0 20 C-52 -13 -14 -34 0 -14 C14 -34 52 -13 0 20'));
  }
  function collectionTitle(){
    return el('Theme').selectedOptions[0].textContent;
  }
  function sheet(){
    if(!wide())return art;
    const roll=document.createElement('canvas');
    roll.width=art.height;roll.height=art.width;
    const ctx=roll.getContext('2d');
    ctx.translate(roll.width,0);ctx.rotate(Math.PI/2);ctx.drawImage(art,0,0);
    return roll;
  }
  function draw(){
    const mode=val('Layout'), length=stock();
    art.width=wide()?1218:812;
    art.height=wide()?812:length*203;
    el('Guide').textContent=layouts[mode][1]+(mode.startsWith('center')?' Center a 3½ in band over the blank middle.':'');
    el('Print').textContent='Print 4 × '+length;
    el('Paper').textContent='Choose 4 × '+length+' in portrait stock, 100% scale, no margins or headers.'+(wide()?' The artwork prints sideways automatically.':'')+' The QR opens the bookstore.';
    if(mode==='original')return original();
    let error='';
    c.fillStyle='white';c.fillRect(0,0,art.width,art.height);
    c.fillStyle=c.strokeStyle='black';
    const split=mode==='split',trim=mode==='trim';
    const w=trim?1015:art.width,h=trim?609:art.height,m=w/2;
    if(trim)c.translate(101,101);
    c.setLineDash([10,8]);
    if(trim){c.lineWidth=2;c.strokeRect(0,0,w,h);}
    if(split)for(const y of [406,812])line(32,y,w-32,y);
    c.setLineDash([]);
    function border(y,height){
      for(const inset of [30,39]){
        c.lineWidth=inset===30?4:2;
        c.strokeRect(inset,y+inset,w-2*inset,height-2*inset);
      }
    }
    if(split){border(0,406);border(812,406);}
    else border(0,h);
    // Reserve the full band plus clearance for small shifts in placement.
    const room=wide()?Math.floor(h/2):split?392:Math.floor((h-711)/2);
    const compact=room<280, roomy=room>=380;
    const brandY=compact?66:roomy?81:76;
    type('S H A D O W S   &   S W E E T H E A R T S',m,brandY,compact?19:23);
    for(const x of [90,w-90]){
      c.save();c.translate(x,brandY-(compact?7:9));
      if(compact)c.scale(.72,.72);
      c.fill(new Path2D('M0 -20 Q2 -2 17 0 Q2 2 0 20 Q-2 2 -17 0 Q-2 -2 0 -20'));c.restore();
    }
    const divider=compact?82:roomy?109:99;
    const scale=compact ? 0.42 : roomy ? 0.78 : 0.6;
    line(85,divider,m-46,divider);
    line(m+46,divider,w-85,divider);
    c.save();c.translate(m,divider);c.scale(scale,scale);
    collectionMark();c.restore();
    const title=compact?32:roomy?51:42;
    const titleY=compact?121:roomy?171:151;
    type(collectionTitle(),m,titleY,title,'italic Georgia',w-135);
    const meta=titleY+(roomy?43:compact?28:38);
    type((val('Pages')||'_____')+' pages     |     '+(val('Series')||'____________'),m,meta,roomy?34:compact?24:29,'bold Arial',w-134);
    const header=meta+(roomy?40:compact?26:34);
    type('C O N T E N T   N O T E S',m,header,compact?19:22);
    const size=compact?22:roomy?29:26;
    const step=size+(split?4:compact?6:8), count=room>=335?3:2;
    const notes=val('Notes'), rows=[];
    c.font=size+'px Arial';
    const max=w-144;
    for(const para of notes.split('\n')){
      let row='';
      for(const word of para.trim().split(/\s+/)){
        const next=row?row+' '+word:word;
        if(row&&c.measureText(next).width>max){rows.push(row);row=word;}
        else row=next;
      }
      rows.push(row);
    }
    if(!notes)for(let i=1;i<=count;i++)line(85,header+i*step,w-85,header+i*step);
    else if(rows.length>count||rows.some(r=>c.measureText(r).width>max))
      error='Shorten the notes to fit '+count+' lines or choose a larger layout.';
    else rows.forEach((row,i)=>type(row,m,header+step*(i+1),size,'normal Arial',max));
    if(wide())line(66,room+8,w-66,room+8,3);
    const unit=compact?4:roomy?6:5;
    const qx=w-78-29*unit;
    const y=h-room+(compact?26:roomy?38:31);
    const x=Math.floor((qx+18)/2);
    const limit=qx-136,code=val('Code');
    qr.forEach((row,j)=>[...row].forEach((bit,i)=>{if(bit==='1')c.fillRect(qx+i*unit,y+j*unit,unit,unit);}));
    if(code){
      try{
        if(!/^[ -~]+$/.test(code))throw Error();
        const bars=document.createElement('canvas');
        const encode=width=>JsBarcode(bars,code,{format:'CODE128',displayValue:false,width,height:29*unit-36,margin:0});
        encode(2);
        if(bars.width>limit)throw Error();
        if(bars.width*1.5<=limit)encode(3);
        c.drawImage(bars,Math.floor(x-bars.width/2),y);
        type(code,x,y+29*unit-4,24,'normal monospace',limit);
      }catch{error='Use a shorter SKU or switch to a wider layout for this barcode.';}
    }else{
      c.setLineDash([8,8]);c.lineWidth=2;c.strokeRect(x-limit/2,y,limit,29*unit);c.setLineDash([]);
    }
    const foot=y+29*unit;
    if(room>=335)type('Thank you for shopping indie!',m,foot+44,28,'italic Georgia');
    type('shadowsandsweethearts.com',m,foot+(room>=335?83:34),compact?22:27);
    if(!compact)type('IG  @shadows_sweethearts',m,foot+(room>=335?119:69),23,'normal Arial');
    if(val('Pages')&&!/^[1-9]\d{0,3}$/.test(val('Pages')))error='Enter a page count from 1 to 9999 or leave it blank.';
    el('Error').textContent=error;
    el('Print').disabled=el('PDF').disabled=!!error;
    return !error;
  }
  function original(){
    c.fillStyle='white';c.fillRect(0,0,812,1218);
    c.fillStyle=c.strokeStyle='black';
    c.lineWidth=4;c.strokeRect(36,36,740,1146);
    c.lineWidth=2;c.strokeRect(47,47,718,1124);
    for(const x of [90,722]){
      for(const y of [92,1126]){
        c.save();c.translate(x,y);
        c.fill(new Path2D('M0 -20 Q2 -2 17 0 Q2 2 0 20 Q-2 2 -17 0 Q-2 -2 0 -20'));c.restore();
      }
    }
    type('S H A D O W S   &   S W E E T H E A R T S',406,101,23);
    line(127,151,348,151);line(464,151,685,151);
    c.save();c.translate(406,151);
    collectionMark();c.restore();
    type(val('Theme'),406,248,84,'italic Georgia');
    type(collectionTitle().split(' · ')[1].toUpperCase()+'  •  BLIND DATE WITH A BOOK',406,299,28);
    line(92,334,720,334,4);
    type('P A G E S',230,386,24);type('R E A D I N G   O R D E R',562,386,22);
    line(381,356,381,464);
    if(val('Pages'))type(val('Pages'),230,451,46,'normal Georgia',224);else line(142,449,318,449);
    if(val('Series'))type(val('Series'),562,451,42,'normal Georgia',300);else line(431,449,692,449);
    line(92,487,720,487,4);
    type('C O N T E N T   N O T E S',406,543,25);
    const notes=val('Notes'), lines=[];
    let error='';
    c.font='30px Arial';
    for(const para of notes.split('\n')){
      let row='';
      for(const word of para.trim().split(/\s+/)){
        const next=row?row+' '+word:word;
        if(c.measureText(next).width>610){lines.push(row);row=word;}else row=next;
      }
      lines.push(row);
    }
    if(!notes)for(let i=0;i<3;i++)line(105,599+48*i,707,599+48*i);
    else if(lines.length>3||lines.some(l=>c.measureText(l).width>610))error='Shorten the content notes to fit three lines.';
    else lines.forEach((l,i)=>type(l,406,600+47*i,30,'normal Arial'));
    const code=val('Code');
    if(code){
      try{
        if(!/^[ -~]+$/.test(code))throw Error();
        const bars=document.createElement('canvas');
        const encode=w=>JsBarcode(bars,code,{format:'CODE128',displayValue:false,width:w,height:115,margin:0});
        encode(2);
        if(bars.width>612)throw Error();
        if(bars.width<=408)encode(3);
        c.drawImage(bars,Math.floor((812-bars.width)/2),743);
        type(code,406,897,27,'normal monospace',615);
      }catch{error='Use a shorter Code 128 value with standard letters, digits or punctuation.';}
    }else{
      c.setLineDash([8,8]);c.lineWidth=2;c.strokeRect(152,729,508,183);c.setLineDash([]);
    }
    line(92,937,720,937,3);
    qr.forEach((row,y)=>[...row].forEach((bit,x)=>{if(bit==='1')c.fillRect(116+x*6,967+y*6,6,6);}));
    type('Thank you for shopping indie!',519,1011,33,'italic Georgia',408);
    type('shadowsandsweethearts.com',519,1066,27,'bold Arial',406);
    type('IG  @shadows_sweethearts',519,1112,26,'normal Arial',394);
    if(val('Pages')&&!/^[1-9]\d{0,3}$/.test(val('Pages')))error='Enter a page count from 1 to 9999 or leave it blank.';
    el('Error').textContent=error;
    el('Print').disabled=el('PDF').disabled=!!error;
    return !error;
  }
  open.onclick=()=>{
    el('Use').hidden=!visibleSquareRows[sq.squareItem.selectedIndex]?.sku;
    draw();box.showModal();
  };
  el('Close').onclick=()=>box.close();
  el('Use').onclick=()=>{el('Code').value=visibleSquareRows[sq.squareItem.selectedIndex]?.sku||'';draw();};
  el('Clear').onclick=()=>{for(const key of ['Pages','Series','Notes','Code'])el(key).value='';draw();};
  box.addEventListener('input',draw);
  el('PDF').onclick=async()=>{
    if(!draw())return;
    const png=sheet().toDataURL(), theme=val('Theme'), length=stock(), mode=val('Layout');
    try{
      const {PDFDocument}=await import('pdf-lib');
      const pdf=await PDFDocument.create();
      pdf.addPage([288,length*72]).drawImage(await pdf.embedPng(png),{x:0,y:0,width:288,height:length*72});
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([await pdf.save()],{type:'application/pdf'}));
      a.download=theme.replace(' ','-')+ (mode==='original'?'-4x6':'-'+mode+'-4x'+length)+'.pdf';a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    }catch{el('Error').textContent='PDF unavailable. Use Print and choose Save as PDF.';}
  };
  // Isolate page geometry from existing product and postage print styles.
  let frame;
  el('Print').onclick=()=>{
    if(!draw())return;
    const printArt=sheet(), length=stock();
    frame?.remove();
    frame=document.createElement('iframe');
    frame.style.cssText='position:fixed;left:-200vw;top:0;width:4in;height:'+length+'in;border:none';
    frame.title='Print wrapper back';
    box.append(frame);
    const doc=frame.contentDocument;
    const style=doc.createElement('style');
    style.textContent='@page{size:4in '+length+'in;margin:0}html,body{margin:0;padding:0}canvas{width:4in;height:'+length+'in;display:block}';
    doc.head.append(style);
    const paper=doc.createElement('canvas');
    paper.width=printArt.width;paper.height=printArt.height;
    paper.getContext('2d').drawImage(printArt,0,0);doc.body.append(paper);
    frame.contentWindow.print();
  };
  if(location.hash==='#blind-date')open.click();
}
setupBlindDate();
