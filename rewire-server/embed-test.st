"Canvas embed protocol test. Creates no real invocation."
| b t site sample ops rejected |
b := { 'id' -> 'ring'. 'type' -> 'freedraw'. 'canEmbed' -> true. 'canClearInside' -> true. 'embed' -> ({'kind' -> 'html'. 'source' -> 'old-content'} asDictionary) } asDictionary.
site := { 'id' -> 'url'. 'type' -> 'text'. 'text' -> 'https://example.org/demo' } asDictionary.
t := RwCanvasTurn new input: { 'id' -> 'example'. 'sessionId' -> 'fake'. 'scene' -> ({'elements' -> {b.site}} asDictionary). 'preview' -> '/9j/' } asDictionary.
sample := '<button onclick="this.textContent=42">运算</button>'.
ops := { (t html: sample in: 'ring') operation. (t three: 'makeEarth({equator:true});' in: 'ring') operation. (t website: 'https://example.org/demo' in: 'ring') operation. (t clearInside: 'ring') operation. (t text: '42' x: 20 y: 30) operation }.
((ops collect: [ :op | op at: 'type' ]) = #('embed' 'embed' 'embed' 'clearInside' 'addText')) ifFalse: [self error: 'Operation type mismatch'].
((t overview includesSubstring: 'old-content') not and: [ (t sourceFor: 'ring') = 'old-content' ]) ifFalse: [self error: 'History mismatch'].
rejected := {
    [ t html: '' in: 'ring' ].
    [ t three: 'makeEarth()' in: 'stale' ].
    [ t html: 'abc' in: 'url' ].
    [ t website: 'https://example.org/missing' in: 'ring' ].
    [ t website: 'javascript:void(0)' in: 'ring' ].
    [ t embed: 'glb' source: 'abc' title: '' fit: 'inside' in: 'ring' ].
    [ t html: (String new: 65537 withAll: $x) in: 'ring' ].
    [ b at: 'locked' put: true. t html: 'abc' in: 'ring' ] } collect: [ :block | [block value. false] on: Error do: [ :err | true ] ].
(rejected allSatisfy: [ :flag | flag ]) ifFalse: [ self error: 'Accepted invalid embed' ].
{ (STONJSON toString: ops). rejected size }
