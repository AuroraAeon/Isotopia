import {Color, DoubleSide, MeshBasicMaterial, ShaderMaterial, Vector3} from 'three'
import type { Look } from './style.ts'

// Render both sides in the same pass. The interpolated normal describes the
// chosen orientation of the surface, even through half twists.
const vertexShader = `
 varying vec3 vNormal;
 varying vec3 vPoint;
 varying vec3 vLocal;
 varying vec3 vPaint;
 varying vec2 vAo;
 varying vec2 vField;
 varying float vDiffWeight;
 attribute vec3 colorway;
 attribute vec2 ao;
 attribute vec2 field;
 attribute float aDiffWeight;
 uniform float swell;
 void main(){
   vec3 displaced = position + normal * swell;
   vec4 p = modelViewMatrix * vec4(displaced,1.);
   vNormal = normalMatrix * normal;
   vPoint = p.xyz;
   vLocal = position;
   vPaint = colorway;
   vAo = ao;
   vField = field;
   vDiffWeight = aDiffWeight;
   gl_Position = projectionMatrix * p;
 }`
const fragmentShader = `
 varying vec3 vNormal;
 varying vec3 vPoint;
 varying vec3 vLocal;
 varying vec3 vPaint;
 varying vec2 vAo;
 varying vec2 vField;
 varying float vDiffWeight;
 uniform vec3 front;
 uniform vec3 back;
 uniform float flatLight;
 uniform float shine;
 uniform vec3 key;
 uniform float alpha;
 uniform float uDiffFade;
 uniform float useColors;
 uniform float pattern;
 uniform float repeatRate;
 uniform float pipe;

 const float PI = 3.14159265;

 vec3 safeNorm(vec3 v, vec3 fallback){
   float l2 = dot(v, v);
   return l2 > 1e-12 ? v * inversesqrt(l2) : fallback;
 }

 float ggxD(float NdotH, float a2){
   float d = NdotH * NdotH * (a2 - 1.0) + 1.0;
   return a2 / (PI * d * d + 1e-5);
 }

 float schlickG(float NdotX, float k){
   return NdotX / (NdotX * (1.0 - k) + k + 1e-5);
 }

 vec3 evalGGX(vec3 N, vec3 V, vec3 L, float NdotV, float a2, float k, vec3 F0){
   float NdotL = max(dot(N, L), 0.0);
   if(NdotL <= 0.0) return vec3(0.0);
   vec3 H = V + L;
   float h2 = dot(H, H);
   vec3 Hn = h2 > 1e-12 ? H * inversesqrt(h2) : N;
   float NdotH = max(dot(N, Hn), 0.0);
   float VdotH = max(dot(V, Hn), 0.0);
   float D = ggxD(NdotH, a2);
   float G = schlickG(NdotV, k) * schlickG(NdotL, k);
   vec3 F = F0 + (1.0 - F0) * pow(clamp(1.0 - VdotH, 0.0, 1.0), 5.0);
   float horizon = smoothstep(0.0, 0.14, NdotL);
   return (D * G * F) / (4.0 * max(NdotV, 1e-4) * max(NdotL, 1e-4) + 1e-5) * NdotL * horizon;
 }

 // Khronos PBR Neutral tone mapping in linear Rec.709 space
 vec3 PBRNeutralToneMapping(vec3 color){
   const float startCompression = 0.8 - 0.04;
   const float desaturation = 0.15;
   float x = min(color.r, min(color.g, color.b));
   float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
   color -= offset;
   float peak = max(color.r, max(color.g, color.b));
   if(peak < startCompression) return color;
   const float d = 1.0 - startCompression;
   float newPeak = 1.0 - d * d / (peak + d - startCompression);
   color *= newPeak / peak;
   float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
   return mix(color, vec3(newPeak), g);
 }

 void main(){
   float nLen2 = dot(vNormal, vNormal);
   vec3 N = nLen2 > 1e-12 ? vNormal * inversesqrt(nLen2) : vec3(0.0, 0.0, 1.0);
   if(!gl_FrontFacing) N = -N;
   vec3 V = safeNorm(-vPoint, vec3(0.0, 0.0, 1.0));
   if(flatLight > 0.5){
     vec3 fn = cross(dFdx(vPoint), dFdy(vPoint));
     float fn2 = dot(fn, fn);
     if(fn2 > 1e-16){
       N = fn * inversesqrt(fn2);
       if(dot(N, V) < 0.0) N = -N;
     }
   }else{
     float nvRaw = dot(N, V);
     if(nvRaw < 0.02) N = safeNorm(N + V * (0.02 - nvRaw), V);
   }
   float NdotV = max(dot(N, V), 1e-4);

   // Linear albedo with intrinsic topological glaze, curvature sheen, and anti-aliased contours
   vec3 pigment = mix(gl_FrontFacing ? front : back, vPaint, useColors);
   float aoVal = clamp(gl_FrontFacing ? vAo.x : vAo.y, 0.35, 1.0);
   if(pipe < 0.5){
     float uHarm = clamp(vField.x, 0.0, 1.0);
     float kCurv = clamp(vField.y, 0.0, 1.0);
     float rimCollar = pow(1.0 - uHarm, 2.4);
     vec3 rimTint = mix(pigment, vec3(0.95, 0.97, 0.96), 0.30);
     pigment = mix(pigment * mix(1.06, 0.82, smoothstep(0.12, 0.96, uHarm)), rimTint, 0.55 * rimCollar);
     vec3 curvTint = clamp(pigment * vec3(1.12, 1.07, 0.95) + vec3(0.028, 0.042, 0.036), 0.0, 1.0);
     pigment = mix(pigment, curvTint, 0.40 * smoothstep(0.16, 0.88, kCurv));
     if(pattern > 0.5){
       if(pattern < 1.5){
         float s = uHarm * (repeatRate * 0.82);
         float fw = max(fwidth(s), 1e-4);
         float dist = abs(fract(s + 0.5) - 0.5);
         float dist2 = abs(fract(s * 2.0 + 0.5) - 0.5);
         float line1 = (1.0 - smoothstep(0.022, 0.022 + fw, dist)) * (1.0 - smoothstep(0.16, 0.58, fw));
         float line2 = (1.0 - smoothstep(0.016, 0.016 + fw * 2.0, dist2)) * (1.0 - smoothstep(0.08, 0.28, fw)) * 0.38;
         float contourMask = max(line1, line2) * smoothstep(0.015, 0.08, uHarm);
         pigment = mix(pigment, pigment * 0.64 + vec3(0.018), 0.38 * contourMask);
       }else{
         float s = pattern < 2.5 ? vLocal.z * repeatRate * 0.55 : (vLocal.x + vLocal.y + vLocal.z) * repeatRate * 0.38;
         float dist = abs(fract(s + 0.5) - 0.5);
         float fw = max(fwidth(s), 1e-4);
         float contourMask = (1.0 - smoothstep(0.024, 0.024 + fw, dist)) * (1.0 - smoothstep(0.12, 0.60, fw));
         pigment = mix(pigment, pigment * 0.62 + vec3(0.016), 0.42 * contourMask);
       }
     }
   }else{
     float contact = clamp(vField.y, 0.0, 1.0);
     aoVal *= 1.0 - 0.18 * contact * contact;
   }

   // Jimenez multi-bounce warm color AO from per-vertex two-sided 3D surfel occlusion
   vec3 aoBounce = aoVal / (aoVal + (1.0 - aoVal) * (1.0 - 0.56 * pigment));
   float fillAo = mix(0.50, 1.0, aoVal);
   float specAo = clamp(pow(aoVal, 1.25), 0.28, 1.0);

   // 3-point studio lighting (key from look.light, opposite cool fill, back rim) + sky/ground hemisphere
   vec3 Lk = safeNorm(key, vec3(-0.45, 0.72, 0.53));
   vec3 Lf = safeNorm(vec3(-Lk.x * 0.85 + 0.25, -Lk.y * 0.55 - 0.25, 0.55), vec3(0.65, -0.35, 0.67));
   vec3 Lr = safeNorm(vec3(-Lk.x * 0.5, 0.68, -0.52), vec3(0.45, 0.68, -0.57));
   vec3 Lsoft = safeNorm(vec3(Lk.x * 0.42, Lk.y * 0.42 + 0.52, 0.74), vec3(0.0, 0.65, 0.76));

   float NdotLk = max(dot(N, Lk), 0.0);
   float NdotLf = max(dot(N, Lf), 0.0);
   float NdotLr = max(dot(N, Lr), 0.0);

   float hemi = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
   vec3 ambientIrr = mix(vec3(0.22, 0.23, 0.26), vec3(0.38, 0.40, 0.44), hemi) * PI * aoBounce;
   float keyWrap = NdotLk * 0.78 + max(dot(N, Lk) * 0.5 + 0.5, 0.0) * 0.08;
   vec3 keyRad = vec3(1.0, 0.985, 0.955) * PI;
   vec3 fillRad = vec3(0.86, 0.92, 1.0) * PI;
   vec3 rimRad = vec3(0.88, 0.93, 1.0) * PI;

   // Subtle subsurface ribbon translucency for thin porcelain-like Seifert sheets
   float backLit = pow(clamp(dot(-N, Lk) * 0.5 + 0.5, 0.0, 1.0), 2.4) * (0.11 * aoVal) * (1.0 - pipe);

   float metal = 0.54 * pipe;
   vec3 F0 = mix(vec3(0.042), clamp(pigment * 0.92 + vec3(0.06), 0.06, 0.98), metal);
   vec3 diffuseIrr = ambientIrr + keyRad * (keyWrap + backLit) + fillRad * (NdotLf * 0.28 * fillAo) + rimRad * (NdotLr * 0.14 * fillAo);
   vec3 diffuse = (pigment * (1.0 - F0) * (1.0 - metal * 0.68) / PI) * diffuseIrr;

   // GGX microfacet specular + Schlick Fresnel + broad studio softbox sheen along curves
   float g = clamp(shine, 0.0, 1.0);
   float roughness = mix(mix(0.74, 0.21, g), mix(0.38, 0.12, g), pipe);
   float a = roughness * roughness;
   float a2 = a * a;
   float kDirect = (roughness + 1.0);
   kDirect = (kDirect * kDirect) / 8.0;

   float softRough = clamp(mix(0.68, 0.30, g), 0.24, 0.72);
   float softA = softRough * softRough;
   float softA2 = softA * softA;
   float kSoft = (softRough + 1.0);
   kSoft = (kSoft * kSoft) / 8.0;

   float specGain = mix(0.16, 1.0, g) * (1.0 + 0.28 * pipe) * specAo;
   vec3 specKey = evalGGX(N, V, Lk, NdotV, a2, kDirect, F0) * keyRad * (0.28 * specGain);
   vec3 specSoft = evalGGX(N, V, Lsoft, NdotV, softA2, kSoft, F0) * vec3(0.97, 0.98, 1.0) * (PI * 0.34 * specGain);
   vec3 specRim = evalGGX(N, V, Lr, NdotV, softA2, kSoft, F0) * rimRad * (0.20 * specGain);

   // Analytic 3-zone studio environment dome reflection for crisp metallic cord & fold definition
   vec3 R = reflect(-V, N);
   float skyBand = smoothstep(-0.08, 0.55, R.y);
   float horizonCore = 1.0 - 0.52 * exp(-14.0 * R.y * R.y);
   float keyBox = pow(max(dot(R, Lsoft), 0.0), 6.0) * 0.45;
   vec3 envTint = mix(vec3(0.20, 0.22, 0.27), vec3(0.86, 0.91, 0.97), skyBand) * horizonCore + vec3(keyBox);
   vec3 Fenv = F0 + (1.0 - F0) * pow(clamp(1.0 - NdotV, 0.0, 1.0), 5.0);
   vec3 envSheen = Fenv * envTint * ((1.0 - roughness * 0.55) * (pipe > 0.5 ? 0.48 : 0.26) * specAo);

   vec3 rgb = diffuse + specKey + specSoft + specRim + envSheen;
   rgb = PBRNeutralToneMapping(max(rgb, 0.0));
   float effectiveAlpha = alpha * mix(1.0, uDiffFade, clamp(vDiffWeight, 0.0, 1.0));
   if(effectiveAlpha <= 0.002) discard;
   gl_FragColor = vec4(rgb, effectiveAlpha);
   #include <colorspace_fragment>
 }`
export function material(pipe=false){
  const result=new ShaderMaterial({side:DoubleSide,vertexShader,fragmentShader,uniforms:{
    front:{value:new Color()},back:{value:new Color()},key:{value:new Vector3()},
    swell:{value:0},flatLight:{value:0},shine:{value:0},alpha:{value:1},uDiffFade:{value:1},
    useColors:{value:0},pipe:{value:+pipe},pattern:{value:0},repeatRate:{value:1}
  }})
  Object.assign(result.defaultAttributeValues,{colorway:[1,1,1],ao:[1,1],field:[0.5,0],aDiffWeight:[1]})
  result.forceSinglePass=true
  result.needsUpdate=true
  return result
}
export function wireMaterial(){
  const fadeUniform={value:1}
  const mat=new MeshBasicMaterial({wireframe:true,transparent:true,opacity:.33,color:0x112538,depthWrite:false,side:DoubleSide})
  mat.userData.uDiffFade=fadeUniform
  mat.customProgramCacheKey=()=>'isotopia-wire-diff-v1'
  mat.onBeforeCompile=shader=>{
    shader.uniforms.uDiffFade=fadeUniform
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>','#include <common>\nattribute float aDiffWeight;\nvarying float vDiffWeight;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\nvDiffWeight = aDiffWeight;')
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>','#include <common>\nuniform float uDiffFade;\nvarying float vDiffWeight;')
      .replace('#include <opaque_fragment>','diffuseColor.a *= mix(1.0, uDiffFade, clamp(vDiffWeight, 0.0, 1.0));\nif (diffuseColor.a <= 0.002) discard;\n#include <opaque_fragment>')
  }
  return mat
}
export function recreate(old:ShaderMaterial|undefined,pipe=false){
  const next=material(pipe)
  if(old){
    next.polygonOffset=old.polygonOffset
    next.polygonOffsetFactor=old.polygonOffsetFactor
    next.polygonOffsetUnits=old.polygonOffsetUnits
    next.visible=old.visible
    if(old.uniforms?.uDiffFade)next.uniforms.uDiffFade.value=old.uniforms.uDiffFade.value
    old.dispose()
  }
  return next
}
export function apply(m:ShaderMaterial,look:Look,r:number){
 const u=m.uniforms,pipe=u.pipe.value
 u.front.value.set(pipe?look.edge:look.front)
 u.back.value.set(pipe?look.edge:look.twoSided?look.back:look.front)
 u.shine.value=look.gloss
 u.swell.value=pipe?r*(look.thickness-1):0
 u.flatLight.value=Number(!pipe&&look.flat)
 u.alpha.value=pipe?1:look.opacity
 u.useColors.value=Number(pipe&&look.colors)
 u.pattern.value=pipe?0:look.texture
 u.repeatRate.value=look.textureScale
 const a=look.light*Math.PI/180
 u.key.value.set(-Math.sin(a),Math.cos(a),.62).normalize()
 const diffActive=(u.uDiffFade?.value??1)<.999
 m.transparent=u.alpha.value<1||diffActive
 m.depthWrite=diffActive?true:u.alpha.value>=1
 m.uniformsNeedUpdate=true
}
