"Install after the canvas lesson and voice extensions. No requests or image snapshot."
| entries patch changes |
entries := OrderedCollection new.
patch := [:cls :selector :digest :marker :edit | | src updated |
    src := (cls >> selector) sourceCode withUnixLineEndings.
    (src includesSubstring: marker) ifFalse: [
        (SHA256 hashMessage: src utf8Encoded) hex = digest
            ifFalse: [self error: 'Inspect ', cls name, '>>', selector].
        updated := edit value: src.
        (updated includesSubstring: marker) ifFalse: [self error: 'Missing drawing hook'].
        entries add: {cls. updated. selector} ] ].

entries add: {RwCanvasResponse. 'draw: pieces
    "One batch of native shapes without captions, timing or a recording."
    (pieces class == Array and: [pieces size <= 160])
        ifFalse: [self error: ''Expected at most 160 shapes''].
    operation := {''type'' -> ''draw''. ''draw'' -> (pieces collect: [:piece | self drawing: piece])} asDictionary.
    (STONJSON toString: operation) size > 100000 ifTrue: [self error: ''Drawing too large''].
    ^ self'}.
patch valueWithArguments: {RwCanvasResponse. #geometryNodes:.
    '81b2a28c2065241ddb94c801068ed9cbb4544af05d204d9145860d4f98cf0600'.
    '#(''lesson'' ''draw'')'. [:source |
        (source copyReplaceAll: '(operation at:''type'')=''lesson''' with: '(#(''lesson'' ''draw'') includes: (operation at:''type''))')
            copyReplaceAll: 'Attach geometry to a lesson' with: 'Expected a drawing or lesson and 1 to 240 geometry nodes' ]}.
entries add: {RwCanvasTurn. 'draw: pieces
    "Use geometry:x:y:width: or geometry:in: for a construction without other shapes."
    pieces ifEmpty: [self error: ''Expected at least one shape''].
    ^ RwCanvasResponse new draw: pieces'}.
entries add: {RwCanvasTurn. 'geometry: nodes x: x y: y width: width
    ^ (RwCanvasResponse new draw: #()) geometry: nodes x: x y: y width: width'}.
entries add: {RwCanvasTurn. 'geometry: nodes in: targetId
    ^ (RwCanvasResponse new draw: #()) geometry: nodes in: targetId'}.

"Keep all existing restrictions on the source of instructions and on embedded content."
patch valueWithArguments: {RwCanvasTurn. #beginFor:.
    '07cf163d3a784b22db2b332eef017f06389d024c6d3680e68fc187769a1d301e'.
    'directDraw'. [:source | | s |
        s := source copyReplaceAll: '每轮交回一个分步画图、几何、文字、清空圈内或嵌入内容的操作' with: '每轮交回一个直接作图、分步讲解、几何、文字、清空圈内或嵌入内容的操作'.
        s := s copyReplaceAll: '收到新回复时画板会预备讲解语音，并按用户设置自动播放。' with:
'先判断用户要成图还是讲解。overview 中 directDraw 为 true 时，普通画图、改图、给出结果、只看成图、不要播放等需求优先直接作图，不需要写讲解词。直接作图一次回填全部可编辑对象，不生成语音，不播放动画，不受自动播放开关影响。缺少 directDraw 的旧画板仍用原来的 lesson: 作图。
    例如 | c t r | c:=Rewire call: ''<编号>''. t:=c message arguments first. c return:(t draw: {#(''rectangle'' 120 100 180 90). #(''text'' 140 130 ''起点''). #(''arrow'' 300 145 ((0 0) (100 0)))})。draw: 收一层图形数组，最多 160 个，图形格式与下文相同。
    直接创建联动几何图用 c return:(t geometry: {#(''point'' -3 0 ''A''). #(''point'' 3 0 ''B''). #(''segment'' (1 2))} x:100 y:150 width:480)。直接更新用 c return:(t geometry: 完整节点数组 in: ''几何图元素id'')。混合原生图形和几何图时，先 r:=t draw: 图形数组，再向 r 发送 geometry:x:y:width: 或 geometry:in:，最后 c return:r。
    只有需要逐步呈现或语音讲解时才编排步骤。普通文字和嵌入不带步骤时直接显示，点播放才朗读。有讲解步骤时画板按用户设置播放。'.
        s := s copyReplaceAll: '解题、作图、推导优先用 t lesson: 分步画到最终答案。' with: '用户要求讲解、演示作图过程或逐步推导时，用 t lesson: 分步画到最终答案。'.
        s copyReplaceAll: '需要可拖动、联动的几何作图时，直接把几何图附到同一个 lesson。' with: '分步讲解中需要联动几何图时，把几何图附到同一个 lesson。' ]}.

changes := OrderedCollection new.
entries do: [:entry | | cls src selector old |
    cls := entry first.
    src := entry second withUnixLineEndings.
    selector := (cls compiler source: src; compile) selector.
    old := cls compiledMethodAt: selector ifAbsent: [nil].
    (old isNil or: [old sourceCode withUnixLineEndings ~= src]) ifTrue: [
        (entry size = 3 ifTrue: [selector = entry third] ifFalse: [old isNil])
            ifFalse: [self error: 'Inspect ', cls name, '>>', selector].
        changes add: {cls. selector. old. src} ] ].
changes do: [:entry | | cls old |
    cls := entry first. old := entry third.
    (cls compiledMethodAt: entry second ifAbsent: [nil]) == old
        ifFalse: [self error: 'Changed during install'].
    (cls compile: entry fourth classified: (old ifNil: ['canvas-drawing'] ifNotNil: [old protocolName])) = entry second
        ifFalse: [self error: 'Install failed'] ].
changes size
