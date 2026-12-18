// Horizontal sections of a male anatomical model. Each row is
// [height, lateral centre, forward centre, half width, half depth].
// Positive Z faces the viewer. Limbs and muscle bellies are mirrored.
const parts = [];
function loft(group, rows, paired = true) {
  for (const sign of paired ? [-1, 1] : [1]) {
    parts.push({ group, rows: rows.map(([y,x,z,w,d]) => [y,x*sign,z,w,d]) });
  }
}

loft('', [[5,0,0,1,2],[8,0,0,11,14],[16,0,0,16,19],[26,0,1,16,19],[32,0,2,15,17],[44,0,7,11,12],[49,0,12,6,7],[50,0,12,1,2]], false);
loft('', [[24,0,19,2,1],[34,0,21,3,3],[36,0,20,3,1]], false);
loft('', [[23,16,0,1,1],[26,16,0,2,4],[35,15,0,1,2]]);
loft('neck', [[34,0,-2,12,13],[52,0,-2,13,15],[69,0,0,21,18]], false);
loft('', [[58,0,0,16,14],[70,0,0,43,22],[90,0,1,48,26],[115,0,0,40,23],[145,0,0,30,20],[166,0,0,34,21],[186,0,0,38,23],[204,0,0,25,16],[210,0,0,5,8]], false);
loft('traps', [[42,10,-10,1,3],[54,12,-11,5,8],[65,21,-10,16,12],[72,20,-12,22,14],[92,10,-21,10,9],[118,3,-20,2,4]]);
loft('upper_back', [[66,33,-12,4,6],[80,30,-16,16,12],[94,26,-18,13,11],[111,14,-20,5,6]]);
loft('lats', [[82,44,-6,2,4],[99,35,-10,13,14],[112,28,-13,15,14],[132,19,-14,14,10],[153,9,-17,4,4]]);
loft('lower_back', [[101,5,-21,3,4],[129,9,-19,9,7],[154,11,-16,15,8],[176,10,-16,9,6],[188,3,-12,2,4]]);
loft('chest', [[68,20,15,10,5],[73,22,17,20,10],[83,22,20,22,14],[96,20,21,20,14],[103,17,22,16,10],[106,15,22,8,5]]);
for (const [y,w] of [[104,13],[119,12],[134,11],[149,10]]) {
  loft('abdominals', [[y,w,21,w-3,4],[y+4,w,21,w-.4,7],[y+12,w,21,w-1,6],[y+(y===149?27:15),w,19,w-3,3]]);
}
loft('abdominals', [[99,36,9,4,6],[117,30,11,9,10],[140,24,12,8,9],[158,22,12,10,9],[182,10,14,4,5]]);
// Deltoids, upper arms, forearm flexors and extensors.
loft('', [[73,49,0,8,10],[94,55,0,14,16],[135,67,-2,10,11],[151,71,0,11,12],[188,84,7,6,7],[201,86,8,6,7]]);
loft('shoulders', [[65,44,0,3,5],[69,47,0,12,13],[80,51,0,17,20],[93,54,1,16,19],[106,60,0,8,12],[112,62,0,2,5]]);
loft('biceps', [[89,51,9,4,6],[105,56,10,12,12],[119,60,10,12,11],[129,63,8,9,8],[141,68,6,3,5]]);
loft('triceps', [[87,54,-9,6,8],[100,57,-10,13,12],[115,62,-10,13,11],[130,67,-8,8,8],[140,68,-7,3,4]]);
loft('forearms', [[125,71,1,3,6],[143,73,1,12,14],[153,75,3,13,14],[173,81,6,9,10],[191,85,8,6,7]]);
loft('forearms', [[135,65,5,3,6],[151,68,9,7,9],[168,75,10,6,7],[188,84,11,2,4]]);
loft('', [[187,85,8,5,6],[202,88,9,9,7],[212,89,9,9,6]]);
loft('', [[196,82,10,3,4],[212,76,13,3,3],[219,74,13,1,2]]);
for (let i=0;i<4;i++) loft('', [[209,82+i*4.6,9,2.6,5],[224,83+i*4.7,10,2.1,4],[234-Math.abs(i-1)*3,83+i*4.6,12,1,2]]);
// Pelvis, thighs, knees, lower legs and feet.
loft('', [[165,20,0,11,14],[192,20,0,20,23],[225,22,0,19,21],[273,24,3,12,14],[286,24,4,12,14],[310,25,0,13,14],[365,26,0,7,8],[380,26,0,8,10]]);
loft('glutes', [[161,17,-13,7,8],[175,19,-15,18,14],[192,20,-15,21,19],[205,20,-14,19,16],[214,19,-12,11,8]]);
loft('abductors', [[162,29,0,3,6],[182,34,-2,7,15],[201,36,-1,7,14],[229,39,0,2,6]]);
loft('adductors', [[185,11,4,7,11],[208,11,4,11,17],[233,13,4,9,15],[260,18,4,4,7]]);
loft('quadriceps', [[177,24,12,5,6],[198,29,12,13,12],[223,31,11,13,13],[244,32,10,10,12],[269,29,10,5,6]]);
loft('quadriceps', [[190,21,16,4,6],[213,22,18,10,11],[235,22,18,9,10],[260,23,15,5,7],[274,24,12,3,5]]);
loft('quadriceps', [[210,16,15,3,5],[240,15,14,8,10],[258,16,13,8,10],[271,18,12,5,6],[275,21,10,2,4]]);
loft('hamstrings', [[198,21,-12,13,8],[222,22,-13,20,13],[243,23,-12,17,12],[269,24,-7,11,7],[280,24,-5,6,4]]);
loft('calves', [[281,24,-4,8,6],[299,24,-9,14,12],[313,24,-10,16,14],[328,25,-9,12,11],[349,26,-6,5,6],[372,26,-5,3,4]]);
loft('calves', [[286,30,6,4,6],[305,32,4,7,10],[330,31,4,6,8],[366,28,4,3,5]]);
loft('', [[369,26,0,7,8],[381,27,4,9,16],[391,29,12,11,26],[396,29,13,11,26],[398,29,13,9,22]]);

export const muscleNames = [...new Set(parts.map(p => p.group).filter(Boolean))].sort();

// Orthographic software renderer. Solve the rotated ellipse at each scanline
// for the nearest surface. The same depth pass supplies tap targets on WebViews
// without WebGL. No render loop runs while the model is stationary.
export function anatomyRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width = 440, H = canvas.height = 810;
  const frame = ctx.createImageData(W,H);
  const depth = new Float32Array(W*H);
  const ids = new Uint8Array(W*H);
  const slices = [];
  parts.forEach(({rows},id) => {
    for (let i=1;i<rows.length;i++) {
      const a=rows[i-1], b=rows[i];
      for (let y=a[0]*2;y<b[0]*2;y++) {
        const t=(y/2-a[0])/(b[0]-a[0]);
        // Cubic interpolation keeps surface normals continuous at each ring.
        const prev = rows[i-2] ?? a, next = rows[i+1] ?? b;
        const [,x,z,w,d] = a.map((v,j) => {
          const m = (b[j]-prev[j]) * (b[0]-a[0]) / (b[0]-prev[0]);
          const n = (next[j]-v) * (b[0]-a[0]) / (next[0]-a[0]);
          return 2*(v + t*t*(3-2*t)*(b[j]-v) + t*(1-t)*((1-t)*m-t*n));
        });
        slices.push({id,y,x,z,w,d});
      }
    }
  });
  function draw(angle, color) {
    const c=Math.cos(angle), s=Math.sin(angle);
    depth.fill(-500);
    frame.data.fill(0);
    for (const {id,y,x,z,w,d} of slices) {
      const centre=W/2+x*c+z*s, front=z*c-x*s;
      const r=Math.hypot(w*c,d*s), slope=(d*d-w*w)*c*s/(r*r);
      for(let u=Math.ceil(centre-r);u<=centre+r;u++) {
        const dx=u-centre, k=y*W+u;
        const surface=front+slope*dx+w*d/r*Math.sqrt(Math.max(0,1-(dx/r)**2));
        if(surface>depth[k]) { depth[k]=surface; ids[k]=id; }
      }
    }
    const palette=parts.map(p=>color(p.group));
    for(let k=W;k<depth.length-W;k++) {
      if(depth[k]===-500) continue;
      const dx=(depth[k-1]-depth[k+1])/2, dy=(depth[k-W]-depth[k+W])/2;
      const nz=1/Math.hypot(dx,dy,1);
      const light=Math.max(0,(.76-.42*dx-.5*dy)*nz);
      const rim=1-nz;
      const shine=55*light**18+18*rim**3;
      const shade=.36+.76*light;
      const rgb=palette[ids[k]];
      for(let j=0;j<3;j++) frame.data[k*4+j]=rgb[j]*shade+shine;
      frame.data[k*4+3]=255;
    }
    ctx.putImageData(frame,0,0);
  }
  function hit(event) {
    const rect=canvas.getBoundingClientRect();
    const k=Math.floor((event.clientY-rect.top)*H/rect.height)*W+Math.floor((event.clientX-rect.left)*W/rect.width);
    return depth[k]>-500 ? parts[ids[k]].group : '';
  }
  return {draw,hit};
}
