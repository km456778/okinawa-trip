import { copyFile,mkdir,readFile,rm,writeFile } from 'node:fs/promises';

const root=new URL('../',import.meta.url);
const target=new URL('.cf-assets/',root);
await rm(target,{recursive:true,force:true});
await mkdir(target,{recursive:true});
const entry=await readFile(new URL('index.html',root),'utf8');
await writeFile(new URL('index.html',target),entry.replace('</head>',
  '<meta name="family-previous-origin" content="https://okinawa-trip-family.onrender.com">\n</head>'));
const files=[
  ...['trip.css','okinawa-coast.jpg','family-map.js','itinerary.js','google-maps.mjs','room-access.js']
    .map(file=>['assets/'+file,'assets/'+file]),
  ['worker/receive.html','site-move/receive.html'],
  ['assets/site-move.js','assets/site-move.js'],
  ...['leaflet.js','leaflet.css','images/layers.png','images/layers-2x.png']
    .map(file=>['node_modules/leaflet/dist/'+file,'vendor/'+file]),
];
for(const [source,destination] of files){
  const output=new URL(destination,target);
  await mkdir(new URL('./',output),{recursive:true});
  await copyFile(new URL(source,root),output);
}
await writeFile(new URL('_headers',target),`/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: geolocation=(self)
/site-move/receive*
  Cache-Control: no-store
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
`);
