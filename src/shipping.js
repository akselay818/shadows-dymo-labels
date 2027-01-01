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
const printShipping = document.createElement('button');
let printFrame;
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

// Inspect the whole Letter page at 144 dpi. Require exactly one 4 x 6
// frame, and blank margins. Reject receipts or ambiguous layouts instead
// of guessing where to cut. Only PDF boxes change, never the postage scale.
function findLabel(sheet, box) {
  const {width:w, height:h} = sheet;
  const pixels = sheet.getContext('2d').getImageData(0,0,w,h).data;
  const ink = (x,y) => {
    const i = 4*(y*w+x);
    return Math.min(pixels[i],pixels[i+1],pixels[i+2]) < 225;
  };
  let left=w, top=h, right=-1, bottom=-1;
  for (let y=0; y<h; y++) {
    for (let x=0; x<w; x++) {
      if (!ink(x,y)) continue;
      if(x<left) left=x;
      if(x>right) right=x;
      if(y<top) top=y;
      if(y>bottom) bottom=y;
    }
  }
  const message = 'Could not isolate one 4 × 6 label. Use a Letter PDF with one upright, outlined label and blank margins, or a standalone 4 × 6 PDF.';
  const width=right-left+1, height=bottom-top+1;
  if (Math.abs(width-576)>2 || Math.abs(height-864)>2) throw Error(message);
  // A border may be stroked just outside the label on all four sides.
  function framed(length, sample) {
    let count=0;
    for(let i=0;i<length;i++) {
      for(let j=0;j<4;j++) if(sample(i,j)){count++; break;}
    }
    return count >= length*0.9;
  }
  if (!framed(width,(i,j)=>ink(left+i,top+j)) ||
      !framed(width,(i,j)=>ink(left+i,bottom-j)) ||
      !framed(height,(i,j)=>ink(left+j,top+i)) ||
      !framed(height,(i,j)=>ink(right-j,top+i))) throw Error(message);
  const x = (left+right+1)/4 - 144;
  const y = box.height - (top+bottom+1)/4 - 216;
  return {x:box.x+Math.max(0,Math.min(box.width-288,x)),
          y:box.y+Math.max(0,Math.min(box.height-432,y)),width:288,height:432};
}

async function raster(bytes, letter=false) {
  const task = getDocument({data:bytes.slice(),isEvalSupported:false,stopAtErrors:true});
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const viewport = page.getViewport({scale:letter ? 2 : 300/72});
    if (page.userUnit !== 1) throw Error('Export this PDF at actual size with standard PDF units.');
    if (letter ? Math.max(viewport.width,viewport.height)>1585 : viewport.width>1202 || viewport.height>2102) throw Error('Check the paper size.');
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

// Print the same 300 dpi sheets used for review, not the visible preview
// (which shows one sheet at a time). Keep other editors and their @page
// rules out of the print job. Reuse the canvases to bound memory for batches.
function preparePrint() {
  if (printFrame) return;
  const inches = placement.value === 'extended' ? 7 : 6;
  const frame = document.createElement('iframe');
  frame.title = 'Shipping labels for printing';
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden','true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:4in;height:'+inches+'in;border:0;pointer-events:none';
  document.body.append(frame);
  printFrame = frame;
  const doc = frame.contentDocument;
  doc.title = 'Shipping labels 4x'+inches;
  const style = doc.createElement('style');
  style.textContent = `
    @page { size: 4in ${inches}in; margin: 0; }
    html, body { margin: 0; padding: 0; width: 4in; line-height: 0; }
    canvas { display: block; width: 4in; height: ${inches}in;
      margin: 0; padding: 0; break-inside: avoid; print-color-adjust: exact;
      -webkit-print-color-adjust: exact; }
    canvas + canvas { page-break-before: always; break-before: page; }
  `;
  doc.head.append(style);
  doc.body.append(...sheets);
}

function printLabels() {
  if (!output || printShipping.disabled || !sheets.length) return;
  try {
    preparePrint();
    printFrame.contentWindow.print();
  } catch {
    status('Could not open the print dialog. Download the PDF to print at actual size.',true);
  }
}

function updateSave() {
  save.disabled = !output || (!['extended','plain'].includes(placement.value) && !approved.checked);
  printShipping.disabled = save.disabled;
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
  const plain = position === 'plain';
  byId('confirmArea').hidden = extended || plain;
  byId('shippingInk').disabled = plain;
  const files = pending.slice();
  review.replaceChildren();
  byId('reviewPages').hidden=true;
  printFrame?.remove();
  printFrame = undefined;
  sheets=[];
  printShipping.textContent = files.length>1 ? 'Print batch ('+files.length+')' : 'Print label';
  save.textContent='Download PDF';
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
    let result, extracted=0;
    for(file of files){
    if(current!==revision)return;
    status('Checking label '+(previews.length+1)+' of '+files.length+'…');
    if (file.size > 15*1024*1024) throw Error('Choose a PDF smaller than 15 MB.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const doc = await PDFDocument.load(bytes,{updateMetadata:false});
    if (doc.getPageCount() !== 1) throw Error('Export a single label per PDF.');
    const page = doc.getPage(0);
    let box = page.getMediaBox();
    const crop = page.getCropBox();
    if (page.getRotation().angle) throw Error('Export an upright PDF without page rotation.');
    if (page.node.Annots()?.size()) throw Error('Flatten annotations before importing the shipping label.');
    if (Object.keys(box).some(key=>box[key]!==crop[key])) throw Error('This PDF has a separate crop area. Export the original at actual size.');
    const matches=(w,h)=>Math.abs(box.width-w)<=0.25 && Math.abs(box.height-h)<=0.25;
    const letter = matches(612,792) || matches(792,612);
    let normalized = bytes;
    if (letter) {
      const scan=await raster(bytes,true);
      if (current!==revision) return;
      box=findLabel(scan,box);
      scan.width=scan.height=0;
      page.setMediaBox(box.x,box.y,288,432);
      page.setCropBox(box.x,box.y,288,432);
      normalized=await doc.save();
      extracted++;
    } else if (!matches(288,432)) {
      throw Error('Use a 4 × 6 portrait PDF or US Letter (8½ × 11 or 11 × 8½) with one upright 4 × 6 label.');
    }
    const original = await raster(normalized);
    if (current !== revision) return;
    if (original.width !== 1200 || original.height !== 1800) throw Error('Export a 4 × 6 inch label at actual size.');
    showSheet(original,'Original label');
    if(files.length>1){
      const pixels=original.getContext('2d').getImageData(0,0,1200,1800).data;
      // Ignore minor antialiasing differences between a full sheet and its standalone copy.
      const ink = new Uint8Array(pixels.length/4);
      for(let j=0,k=0; j<pixels.length; j+=4,k++) {
        ink[k] = (pixels[j]*299+pixels[j+1]*587+pixels[j+2]*114 < 128000) ? 1 : 0;
      }
      const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',ink));
      const key=hash.join('.');
      if(fingerprints.has(key))throw Error('Duplicate shipping label. Remove the duplicate and try again.');
      fingerprints.add(key);
    }
    let sheet=original;
    result=normalized;
    if (!plain) {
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
        const compact = {x:position === 'left' ? 15 : box.width-213, y:10, width:198, height:25, compact:true};
        if (isClear(compact)) area = compact;
      }
      if (!area) throw Error('This area contains print. Try the other corner, choose No logo, or use 4 × 7 inch stock.');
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
      sheet = await raster(result);
    }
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
    const note = extracted ? 'Extracted '+extracted+' of '+files.length+' from Letter paper at actual size. ' : '';
    status(note + (plain?'Review each label and print on 4 × 6 stock at 100%.':extended?'The logo sits below the original 4 × 6 label. Print on 4 × 7 stock.':
      'Review the logo placement and confirm your provider permits this area before printing or downloading.'));
    updateSave();
  } catch (error) {
    if (current === revision) status((file && files.length>1?file.name+' — ':'')+(error.message || 'Choose an unlocked shipping label PDF.'),true);
  }
}

export function startShipping(image) {
  artwork = image;
  printShipping.type = 'button';
  printShipping.id = 'printShipping';
  printShipping.className = 'accent';
  printShipping.disabled = true;
  printShipping.onclick = printLabels;
  save.className = 'outline';
  save.before(printShipping);
  save.parentElement.nextElementSibling.textContent =
    'Print opens your browser’s print dialog. Choose matching 4 × 6 or 4 × 7 stock, 100% scale, no margins and one copy. Check the preview before printing.';
  const label = document.querySelector('label[for="postage"]');
  label.textContent = 'Shipping PDFs · 4 × 6 or US Letter';
  fileInput.nextElementSibling.textContent = 'Mix both sizes in one batch. Use one upright 4 × 6 label per PDF. Letter sheets can be portrait or landscape with a single outlined label and blank margins. Up to 20 PDFs, 40 MB total. Check tracking numbers before printing. Files stay in this tab.';
  placement.add(new Option('4 × 6 in · No logo','plain'));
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

