"Apply after direct-draw.st. Only add framing guidance to the sender comment."
| previous source marker oldNote perStep note revised quote |
previous := RwCanvasTurn >> #beginFor:.
source := previous sourceCode.
marker := '分步讲解中需要联动几何图时，把几何图附到同一个 lesson。'.
oldNote := '播放按步骤取景。长讲解可分区作图，同一段推导画在相邻位置，换主题时另选空白区域。每步的关注数组只列当前需要看清的原图元素 ID 或本轮几何节点，新增图形会自动入镜。需要回看本轮先前画过的区域时，可在关注数组写 #(''step:1'') 指第一步，按从 1 开始的步号替换数字。没有新增图形和关注对象时延续上一镜头。只有需要同屏对照时才把相距很远的对象放进同一步。'.
perStep := '播放始终沿用用户当前的画板缩放比例，只平移到本步新增图形和关注对象的整体中心。每步只讲一块区域，把相距很远的内容拆成不同步骤，以免中心落在空白处。同一段推导放在相邻位置。关注数组可列本步要看的原图元素 ID 或本轮几何节点。回看本轮先前画过的区域时可用 #(''step:1'') 指第一步，按从 1 开始的步号替换数字。没有新增图形和关注对象时停留在原处。'.
note := perStep copyReplaceAll: '只平移到本步新增图形和关注对象的整体中心。' with: '连续几步补画同一幅图时共用整幅图的中心，换图才平移。给同一幅图补充独立标注时，可在关注数组引用这幅图的起始步骤。'.
(source includesSubstring: perStep) ifTrue: [ oldNote := perStep ].
quote := Character value: 34.
(source includesSubstring: note) ifTrue: [ 0 ] ifFalse: [
    ((source includesSubstring: marker) and: [
        (source findString: marker startingAt: (source findString: marker) + 1) = 0 and: [
        ((source copyFrom: 1 to: (source findString: marker) - 1) occurrencesOf: quote) odd ] ])
        ifFalse: [ self error: 'Expected one instruction inside a comment' ].
    revised := (source includesSubstring: oldNote)
        ifTrue: [ source copyReplaceAll: oldNote with: note ]
        ifFalse: [ source copyReplaceAll: marker with: note, String cr, '    ', marker ].
    ((revised copyAfterLast: quote) = (source copyAfterLast: quote) and: [
        (RwCanvasTurn >> #beginFor:) == previous ])
        ifFalse: [ self error: 'Canvas sender changed' ].
    RwCanvasTurn compile: revised classified: previous protocolName.
    ((RwCanvasTurn >> #beginFor:) sourceCode includesSubstring: note)
        ifFalse: [ self error: 'Framing guidance was not installed' ].
    1 ]
