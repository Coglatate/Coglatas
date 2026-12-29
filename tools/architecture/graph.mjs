// Iterative Kosaraju. Traverse sorted adjacency lists so witnesses survive reordering.
const ordered = items => [...new Set(items)].sort();
export function graph(edges, isolated = []) {
  const pairs = edges.filter(e => e.resolution === 'resolved' && e.source && e.target)
    .toSorted((a,b) => {
      const x = JSON.stringify(a), y = JSON.stringify(b);
      return x < y ? -1 : Number(x > y);
    });
  const nodes = ordered([...isolated, ...pairs.flatMap(e => [e.source,e.target])]);
  const out = new Map(nodes.map(n => [n,new Map()]));
  const into = new Map(nodes.map(n => [n,new Map()]));
  for (const e of pairs) {
    out.get(e.source).set(e.target,e);
    into.get(e.target).set(e.source,e);
  }
  function traverse(order, adj, finish) {
    const seen = new Set();
    const groups = [];
    for (const start of order) {
      if (seen.has(start)) continue;
      const group = [], stack = [[start,false]];
      while (stack.length) {
        const [v,done] = stack.pop();
        if (done) { group.push(v); continue; }
        if (seen.has(v)) continue;
        seen.add(v);
        stack.push([v,true]);
        for (const w of adj.get(v).keys()) if (!seen.has(w)) stack.push([w,false]);
      }
      groups.push(group);
    }
    return finish ? groups.flat().reverse() : groups;
  }
  const components = traverse(traverse(nodes,out,true),into,false).map(g=>g.sort());
  const index = new Map(components.flatMap((g,i)=>g.map(n=>[n,i])));
  const depths = [];
  const cycles = [];
  for (let i=components.length-1; i>=0; i--) {
    const members = components[i];
    depths[i] = 0;
    const categories = new Set();
    for (const v of members) for (const [w,e] of out.get(v)) {
      const j = index.get(w);
      if (j !== i) depths[i] = Math.max(depths[i], depths[j]+1);
      else categories.add(e.type);
    }
    if (!categories.size) continue;
    const start = members[0], queue = [start], prev = new Map();
    search: for (const v of queue) for (const [w,e] of out.get(v)) {
      if (index.get(w)!==i || prev.has(w) || (v===w && members.length>1)) continue;
      prev.set(w,e);
      if (w===start) break search;
      queue.push(w);
    }
    let v = start;
    const witness = [];
    do {
      const edge = prev.get(v);
      witness.push(edge);
      v = edge.source;
    } while (v !== start);
    cycles.push({members,categories:ordered(categories),witness:witness.reverse(),issue:3901});
  }
  const metrics = nodes.map(id=>{
    const fanIn = into.get(id).size, fanOut = out.get(id).size;
    return {id,fanIn,fanOut,instability:fanIn+fanOut ? fanOut/(fanIn+fanOut) : null,
      depth:depths[index.get(id)],scc:components[index.get(id)].length};
  });
  for (const cycle of cycles) {
    const members=new Set(cycle.members);
    cycle.categories=ordered(pairs.filter(e=>members.has(e.source)&&members.has(e.target)).map(e=>e.type));
  }
  return {metrics,cycles};
}
