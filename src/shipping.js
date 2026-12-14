import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerSource from 'pdfjs-dist/build/pdf.worker.min.mjs?raw';

GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([workerSource], {type:'text/javascript'}));
const byId = id => document.getElementById(id);
const fileInput = byId('postage');
const placement = byId('placement');
const approved = byId('approvedArea');
const logo = byId('shippingLogo');
const preview = byId('shippingPreview');
const save = byId('saveShipping');
let revision = 0;
let output;
const review=byId('reviewPage');
let sheets=[];
let pending=[];
function renderQueue(){
  const list=byId('pdfList');
  list.replaceChildren();
  byId('shippingQueue').hidden=!pending.length;
  fileInput.hidden=!!pending.length;
  byId('queueCount').textContent=pending.length+' / 20 PDFs';
  byId('addPDFs').disabled=pending.length>=20;
  pending.forEach((file,index)=>{
    const row=document.createElement('li');
    const remove=document.createElement('button');
    remove.type='button';
    remove.textContent='Remove';
    remove.className='view-item';
    remove.setAttribute('aria-label','Remove '+file.name);
    remove.onclick=()=>{pending.splice(index,1);renderQueue();refresh();};
    row.append(file.name+' ',remove);list.append(row);
  });
}
function reviewSheet(){
  const sheet=sheets[review.selectedIndex];
  if(sheet)showSheet(sheet,placement.value==='extended'?'4 × 7 inch preview':'4 × 6 inch preview');
}
review.onchange=reviewSheet;
let artwork;

function status(message, problem = false) {
  byId('shippingStatus').textContent = message;
  byId('shippingStatus').classList.toggle('problem',problem);
}

function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),30000);
}

function renderLogo() {
  const ctx = logo.getContext('2d',{willReadFrequently:true});
  ctx.fillStyle = 'white';
  ctx.fillRect(0,0,logo.width,logo.height);
  ctx.drawImage(artwork,0,0,logo.width,logo.height);
  if (byId('shippingInk').value === 'color') return;
  const image = ctx.getImageData(0,0,logo.width,logo.height);
  const data = image.data;
  for (let i=0;i<data.length;i+=4) {
    const ink = 0.299*data[i]+0.587*data[i+1]+0.114*data[i+2] < 137 ? 0 : 255;
    data[i] = data[i+1] = data[i+2] = ink;
  }
  ctx.putImageData(image,0,0);
}

async function raster(bytes) {
  const task = getDocument({data:bytes.slice(),isEvalSupported:false,stopAtErrors:true});
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const viewport = page.getViewport({scale:300/72});
    if (viewport.width>1202 || viewport.height>2102) throw Error('Check the paper size.');
    const sheet = document.createElement('canvas');
    sheet.width = Math.round(viewport.width);
    sheet.height = Math.round(viewport.height);
    await page.render({canvasContext:sheet.getContext('2d'),viewport}).promise;
    return sheet;
  } finally {
    await task.destroy();
  }
}

function showSheet(sheet, heading) {
  preview.width = sheet.width;
  preview.height = sheet.height;
  preview.getContext('2d').drawImage(sheet,0,0);
  preview.hidden = false;
  logo.hidden = true;
  byId('shippingHeading').textContent = heading;
}

function updateSave() {
  save.disabled = !output || (placement.value !== 'extended' && !approved.checked);
}

async function refresh() {
  const current = ++revision;
  output = null;
  approved.checked = false;
  updateSave();
  preview.hidden = true;
  preview.width = 0;
  logo.hidden = false;
  byId('shippingHeading').textContent = 'Logo preview';
  const position = placement.value;
  const extended = position === 'extended';
  byId('confirmArea').hidden = extended;
  const files = pending.slice();
  review.replaceChildren();
  byId('reviewPages').hidden=true;
  sheets=[];
  save.textContent=files.length>1?'Download batch PDF':'Download branded PDF';
  let file;

  status('Preparing preview…');
  try {
    await artwork.decode();
    if (current !== revision) return;
    renderLogo();
    if (!files.length) return status('Choose a PDF to preview the full shipping label.');
    if(files.length>20||files.reduce((n,f)=>n+f.size,0)>40*1024*1024)throw Error('Choose up to 20 labels totaling 40 MB or less.');
    const combined=await PDFDocument.create();
    const fingerprints=new Set(), previews=[];
    let result;
    for(file of files){
    if(current!==revision)return;
    status('Checking label '+(previews.length+1)+' of '+files.length+'…');
    if (file.size > 15*1024*1024) throw Error('Choose a PDF smaller than 15 MB.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const doc = await PDFDocument.load(bytes,{updateMetadata:false});
    if (doc.getPageCount() !== 1) throw Error('Export a single label per PDF.');
    const page = doc.getPage(0);
    const box = page.getMediaBox();
    const crop = page.getCropBox();
    if (page.getRotation().angle || Math.abs(box.width-288)>0.25 || Math.abs(box.height-432)>0.25 ||
        Object.keys(box).some(key=>box[key]!==crop[key]) || page.node.Annots()?.size()) {
      throw Error('Choose an uncropped 4 × 6 inch portrait PDF without rotation.');
    }
    const original = await raster(bytes);
    if (current !== revision) return;
    if (original.width !== 1200 || original.height !== 1800) throw Error('Export a 4 × 6 inch label at actual size.');
    showSheet(original,'Original label');
    if(files.length>1){
      const pixels=original.getContext('2d').getImageData(0,0,1200,1800).data;
      const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',pixels));
      const key=hash.join('.');
      if(fingerprints.has(key))throw Error('Duplicate shipping label. Remove the duplicate and try again.');
      fingerprints.add(key);
    }
    // Use PDF points. Extend the lower edge without moving any postal content.
    const dots = 300/72;
    function logoArea(width) {
      const height = width * logo.height/logo.width;
      if (extended) return {x:(box.width-width)/2, y:-(72+height)/2, width, height};
      return {x:position === 'left' ? 15 : box.width-width-15, y:14, width, height};
    }
    function isClear({x,y,width,height}) {
      // Leave a 1/8 inch buffer around the logo and exclude the outside frame.
      const region = original.getContext('2d').getImageData(
        Math.floor((x-9)*dots),Math.floor((box.height-height-y-9)*dots),
        Math.ceil((width+18)*dots),Math.ceil((height+18)*dots));
      return region.data.every(value => value >= 245);
    }
    let area = extended ? logoArea(76) : [94,76,60].map(logoArea).find(isClear);
    // A low horizontal imprint fits the shallow footer on some USPS formats.
    if (!area) {
      const compact = {x:position === 'left' ? 15 : box.width-213, y:9, width:198, height:25, compact:true};
      if (isClear(compact)) area = compact;
    }
    if (!area) throw Error('This area contains print. Try the other corner or use 4 × 7 inch stock.');
    const {x,y,width,height} = area;
    if (extended) {
      page.setMediaBox(box.x,box.y-72,box.width,box.height+72);
      page.setCropBox(box.x,box.y-72,box.width,box.height+72);
    }
    const image = await doc.embedPng(logo.toDataURL());
    page.drawImage(image,{x:box.x+x,y:box.y+y,width:area.compact ? height*logo.width/logo.height : width,height});
    if (area.compact) {
      const color = byId('shippingInk').value === 'color';
      const title = await doc.embedFont(StandardFonts.TimesRomanBold);
      const sub = await doc.embedFont(StandardFonts.HelveticaBold);
      const line = (text,font,size,offset,ink) => page.drawText(text,{
        font,size,x:box.x+x+117-font.widthOfTextAtSize(text,size)/2,
        y:box.y+y+offset,color:color?ink:rgb(0,0,0)
      });
      line('Shadows & Sweethearts',title,14,12,rgb(.10,.18,.26));
      line('THRILLER & ROMANCE BOOKSHOP',sub,7,2,rgb(.49,.13,.16));
    }
    result = await doc.save();
    const sheet = await raster(result);
    if (current !== revision) return;
    previews.push(sheet);
    if(files.length>1){
      const [copy]=await combined.copyPages(doc,[0]);
      combined.addPage(copy);
    }
    }
    if(files.length>1)result=await combined.save();
    if(current!==revision)return;
    sheets=previews;
    files.forEach((f,i)=>review.add(new Option((i+1)+' · '+f.name,i)));
    byId('reviewPages').hidden=files.length<2;
    reviewSheet();
    output = new Blob([result],{type:'application/pdf'});
    status(extended?'The logo sits below the original 4 × 6 label. Print on 4 × 7 stock.':
      'Review the logo placement and confirm your provider permits this area before downloading.');
    updateSave();
  } catch (error) {
    if (current === revision) status((file && files.length>1?file.name+' — ':'')+(error.message || 'Choose an unlocked shipping label PDF.'),true);
  }
}

export function startShipping(image) {
  artwork = image;
  byId('addPDFs').onclick=()=>fileInput.click();
  fileInput.onchange=()=>{
    pending.push(...fileInput.files);
    fileInput.value='';
    renderQueue();
    refresh();
  };
  placement.onchange = byId('shippingInk').onchange = refresh;
  approved.onchange = updateSave;
  byId('clearShipping').onclick = () => {
    pending=[];renderQueue();fileInput.value = '';
    refresh();
  };
  save.onclick = () => {
    if (output && !save.disabled) download(output,placement.value==='extended'?'shipping-4x7.pdf':'shipping-4x6.pdf');
  };
  byId('saveShippingLogo').onclick = () => logo.toBlob(blob=>download(blob,'shadows-sweethearts-shipping-logo.png'));
  refresh();
}
