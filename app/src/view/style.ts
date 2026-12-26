export const palettes=[
 ['Celadon','#11756b','#88c7b4','#b85c28'],
 ['Terracotta','#b84b31','#e6b182','#26313f'],
 ['Ultramarine','#2d3f91','#9aa8e8','#c89135'],
 ['Ochre','#a8731e','#ebd18c','#3d281c'],
 ['Porcelain','#eae4d7','#35485c','#c23622'],
] as const
export type Look={
  front:string;back:string;edge:string;ground:string;opacity:number;gloss:number
  thickness:number;surface:boolean;boundary:boolean;wire:boolean;flat:boolean;colors:boolean
  projection:boolean;focal:number;light:number;grid:boolean;twoSided:boolean
  texture:number;textureScale:number
  transitions:boolean;dissolveSpeed:number;flightSpeed:number;settleSpeed:number
}
export const paper='#f3f4f1'
export type TransitionReason = 'knot-switch' | 'braid-edit' | 'reduction-toggle' | 'layout-morph' | 'none'
export type TransitionMode = 'global' | 'local-diff' | 'layout-morph'
export const initialLook:Look={front:palettes[0][1],back:palettes[0][2],edge:palettes[0][3],ground:paper,opacity:1,gloss:.64,thickness:1,surface:true,boundary:true,wire:false,flat:false,colors:true,projection:false,focal:35,light:32,grid:true,twoSided:true,texture:1,textureScale:7,transitions:true,dissolveSpeed:1,flightSpeed:1,settleSpeed:1}
export type Ride={on:boolean;paused:boolean;speed:number;track:number;restart:number;offset:number;roll:number}
export const still:Ride={on:false,paused:false,speed:1,track:0,restart:0,offset:1,roll:0}
export type ViewAction='fit'|'reset'|'in'|'out'|'front'|'right'|'top'|'left'|'up'|'down'|'turn'|'posX'|'negX'|'posY'|'negY'|'posZ'|'negZ'
export const tint=['#c44133','#355ec9','#8f4ec9','#b88922','#287d56']
export type RenderMetrics = {
  backend: 'WebGL 2' | 'CPU'
  zoom: number
  frameMs: number
  gpuMs: number | null
  fps: number
  drawCalls: number
  triangles: number
  vertices: number
  pixelWidth: number
  pixelHeight: number
  dpr: number
  contextLostCount: number
}
