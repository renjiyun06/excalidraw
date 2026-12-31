"Install after the canvas and voice scripts. Only the canvas service changes.
 The gateway already requires the same LAN / execution scope as writableWebPeer:.
 Export only display labels and opaque IDs, never desktop paths or edit bindings."
| changes stage patch |
changes := OrderedCollection new.
stage := [ :selector :digest :source | | old src |
    old := RwCanvasService compiledMethodAt: selector ifAbsent: [ nil ].
    src := source withUnixLineEndings.
    (old isNil or: [ old sourceCode withUnixLineEndings ~= src ]) ifTrue: [
        (old ifNil: [ digest isNil ] ifNotNil: [
            (SHA256 hashMessage: old sourceCode withUnixLineEndings utf8Encoded) hex = digest ])
            ifFalse: [ self error: 'Inspect RwCanvasService>>', selector ].
        (RwCanvasService compiler source: src; compile) selector = selector
            ifFalse: [ self error: 'Unexpected selector' ].
        changes add: { selector. old. src } ] ].

stage value: #sessionRowsFor: value: nil value:
'sessionRowsFor: node
    "Under the relay lock. Traverse the shared sibling order, then the project
    roots as in the web list. Empty branches never produce a row."
    | rows sessions outline groups projects visit |
    rows := OrderedCollection new.
    sessions := Dictionary new.
    node sessions do: [ :each |
        (each isArchived or: [ each id size ~= 61 ]) ifFalse: [
            sessions at: each id asString put: each ] ].
    outline := node displayOutline: true.
    groups := Dictionary new.
    projects := OrderedCollection new.
    (outline at: ''folders'') do: [ :item | | id project |
        id := item at: ''id''.
        project := item at: ''project'' ifAbsent: [ false ].
        project ifTrue: [ projects add: id ].
        groups at: id put: { ''id'' -> id. ''name'' -> (item at: ''name'').
            ''project'' -> project } asDictionary ].
    visit := [ :parent :trail | | children |
        children := node outlineChildrenIn: parent.
        parent isEmpty ifTrue: [ children addAll: projects ].
        children do: [ :id |
            groups at: id ifPresent: [ :group |
                visit value: id value: (trail copyWith: group) ] ifAbsent: [
                sessions at: id ifPresent: [ :session | | state |
                    state := session sessionStatus.
                    rows add: { ''id'' -> id. ''name'' -> session name.
                        ''nodeId'' -> node nodeId. ''nodeName'' -> node displayName.
                        ''trail'' -> (trail collect: #copy).
                        ''online'' -> (state at: #online). ''busy'' -> (state at: #busy).
                        ''paused'' -> (state at: #paused) } asDictionary ] ] ] ].
    visit value: '''' value: #().
    ^ rows asArray'.

stage value: #sessions value: '7368498573b725006962d6dd596cd9c3bdec5b51d2be5e42bd4f2b5f2fbd7f46' value:
'sessions
    "Keep the flat sessions array for older clients."
    ^ Rewire relay sessionCritical: [
        Rewire relay directoryEntries flatCollect: [ :record |
            self sessionRowsFor: (record at: #node) ] ]'.

"An old tab may have a now-archived selection. Recheck under the same lock
 as dispatch, including after asynchronous voice transcription."
patch := [ :selector :digest :before :after | | src |
    src := (RwCanvasService >> selector) sourceCode withUnixLineEndings.
    (src includesSubstring: after) ifFalse: [
        (src includesSubstring: before) ifFalse: [ self error: 'Missing hook in ', selector ].
        stage value: selector value: digest value: (src copyReplaceAll: before with: after) ] ].
patch value: #start:on: value: '99dd2efac251d1b9bba8192b4029007cd4869c33dbd476662dc80d4c49a4230c'
    value: 'state := session sessionStatus.'
    value: 'session isArchived ifTrue: [ ^ self error: ''unavailable'' code: 409 ].
        state := session sessionStatus.'.
patch value: #prepareVoice:on: value: '3982926a600b40187ff5df986dcb860f2b45ae2a434d22d6fc85ddf597cc7170'
    value: 'state := Rewire relay sessionCritical:[session sessionStatus].'
    value: 'state := Rewire relay sessionCritical:[
        session isArchived ifTrue:[^ self error:''unavailable'' code:409].
        session sessionStatus].'.
patch value: #dispatchVoice:to: value: '0f102b9d24e0973d5a8fd78983eac334c9ba42583e956205aa86d540efff6fac'
    value: 'state := session sessionStatus.'
    value: 'session isArchived ifTrue:[^ false].
        state := session sessionStatus.'.

changes do: [ :entry |
    (RwCanvasService compiledMethodAt: entry first ifAbsent: [ nil ]) == entry second
        ifFalse: [ self error: 'Canvas service changed during installation' ].
    (RwCanvasService compile: entry third classified: 'canvas-session-directory') = entry first
        ifFalse: [ self error: 'Install failed' ] ].
changes size
