"Install after the playback camera guidance. Only edit the invocation comment."
| method source marker note quote revised |
method := RwCanvasTurn >> #beginFor:.
source := method sourceCode.
marker := '分步讲解中需要联动几何图时，把几何图附到同一个 lesson。'.
note := '用户要看旋转、沿轴翻折、平移、放缩或点的运动过程时，用分步讲解 lesson: 配合 geometry:，即使没说要语音也要演示。明确只要成图时仍直接作图。先用一步建立原图、中心或轴，下一步单独讲动作，把变换节点 ID 放进这一步的关注数组。播放器会保留原图并按本步进度连续变换。普通 draw 只会画出笔迹，不能代替变换。不要只画终点或用多条静态线模拟转动。
    例如 r:=t lesson: { {''先画线段 OA。''. #(''g1'' ''g2'' ''g3'')}. {''绕 O 逆时针旋转九十度，长度不变。''. #(''g4'' ''g5''). #(). 3000} }. r geometry: {#(''point'' 0 0 ''O''). #(''point'' 4 0 ''A''). #(''segment'' (1 2)). {''rotation''. #(3 1). {''angle''->90} asDictionary}. {''rotation''. #(2 1). {''angle''->90. ''label''->''A′''} asDictionary}} x:100 y:150 width:480. c return:r 。
    rotation 和 dilation 的父对象依次为原对象、中心点。angle 正数逆时针，负数顺时针。dilation 用 factor。沿直线翻折用 #(''reflection'' (3 6))，3 是原对象，6 是轴线。平移用 #(''translation'' (3 1 2))，向量从点 1 到点 2。三角形等多边形要把各边用相同参数变换并在同一步关注，让整图一起动。也可变换各顶点并在同一步连接像点。连续动作分步，后一步引用前一步的像。多幅动态例图共用一份几何节点数组，分区放置。更新已有几何图用 geometry:in:，同编号自由点的位置、旋转角或位似比可从旧值连续变到新值。'.
note := String cr join: note lines.
quote := Character value: 34.
(source includesSubstring: note) ifTrue: [ 0 ] ifFalse: [
    ((source includesSubstring: marker) and: [
        (source findString: marker startingAt: (source findString: marker) + 1) = 0 and: [
        ((source copyFrom: 1 to: (source findString: marker) - 1) occurrencesOf: quote) odd ] ])
        ifFalse: [ self error: 'Expected the geometry lesson instructions in one comment' ].
    revised := source copyReplaceAll: marker with: marker, String cr, '    ', note.
    ((revised copyAfterLast: quote) = (source copyAfterLast: quote) and: [
        (RwCanvasTurn >> #beginFor:) == method ])
        ifFalse: [ self error: 'Canvas sender changed' ].
    RwCanvasTurn compile: revised classified: method protocolName.
    ((RwCanvasTurn >> #beginFor:) sourceCode includesSubstring: note)
        ifFalse: [ self error: 'Motion guidance was not installed' ].
    1 ]
