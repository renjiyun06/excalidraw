"Rewire Canvas voice playback. Install after the base canvas. No account secrets in this source."
| host entries changes |
host := Smalltalk globals at: #RwCanvasSpeech ifAbsent: [
    (Object << #RwCanvasSpeech)
        slots: #(jobs lock gate window started);
        sharedVariables: #(Current);
        package: 'Rewire-Canvas';
        install ].
(host instVarNames asArray = #(jobs lock gate window started)) ifFalse:[self error:'Inspect the existing speech service'].
entries := {
    { host class. 'current
    ^ Current ifNil: [Current := self new]' }.

    { host. 'initialize
    super initialize.
    jobs := Dictionary new.
    lock := Mutex new.
    self prepareSynthesisGate.
    window := Time millisecondClockValue.
    started := 0' }.

    { host. 'prepareSynthesisGate
    "Called at initialization or under the queue lock. Never swap out a
     gate with work in flight when upgrading a running, serial service."
    (gate isNil or: [gate class == Mutex]) ifFalse: [^ self].
    (jobs values includes: #running) ifTrue: [^ self].
    gate := Semaphore new signal; signal; yourself' }.

    { host. 'directory
    ^ FileLocator home / ''.cache'' / ''rewire'' / ''canvas-audio''' }.

    { host. 'keyFor: text
    ^ (SHA256 hashMessage: text utf8Encoded) hex' }.

    { host. 'manifest: board turn: turnId
    ^ self directory / ((self keyFor: board, ''/'', turnId), ''.json'')' }.

    { host. 'stepsFor: operation
    "A simple answer is playable without any additional authoring."
    | kind text steps pending |
    (operation includesKey: ''steps'') ifTrue: [^ operation at: ''steps''].
    kind := operation at: ''type'' ifAbsent: [^ #()].
    kind = ''embed'' ifTrue: [
        text := (operation at: ''content'') at: ''title'' ifAbsent: [''''].
        ^ { { ''caption'' -> ((text ifEmpty: [''内容'']), ''已放入画板。双击进入交互。''). ''focus'' -> #() } asDictionary } ].
    kind = ''addText'' ifFalse: [^ #()].
    text := operation at: ''text''.
    steps := OrderedCollection new.
    pending := WriteStream on: (String new: 128).
    text do: [:ch |
        pending nextPut: ch.
        ((pending position >= 180) or: [
            ((ch = Character lf or: [ch = Character cr]) and: [pending position > 3]) or: [
                pending position >= 32 and: [''。！？；.!?;'' includes: ch] ] ]) ifTrue: [
            pending contents trimBoth ifNotEmpty: [:s | steps add: s].
            pending := WriteStream on: (String new: 128) ] ].
    pending contents trimBoth ifNotEmpty: [:s|steps add: s].
    ^ steps asArray collect: [:s | { ''caption'' -> s } asDictionary]' }.

    { host. 'remember: result board: board
    "Record only the spoken captions and references belonging to a completed server reply.
     No browser-supplied text is accepted at the synthesis endpoint."
    | file steps |
    (result at: ''status'' ifAbsent: [nil]) = ''completed'' ifFalse: [^ self].
    file := self manifest: board turn: (result at: ''id'').
    file isFile ifTrue: [result at: ''playable'' put: true. ^ self].
    steps := self stepsFor: (result at: ''operation'').
    steps ifEmpty: [^ self].
    self directory ensureCreateDirectory.
    file writeStreamDo: [:stream | stream nextPutAll: (STONJSON toString: steps)].
    result at: ''playable'' put: true.
    self scheduleCleanup' }.

    { host. 'error: reason code: status
    ^ {status. { ''error'' -> reason } asDictionary}' }.

    { host. 'handle: packet
    | file steps step index turnId |
    turnId := packet at: ''id''.
    file := self manifest: (packet at: ''board'') turn: turnId.
    file isFile ifFalse: [^ self error: ''no-playback'' code: 404].
    steps := STONJSON fromString: file contents.
    self scheduleCleanup.
    (packet at: ''action'') = ''playback'' ifTrue: [
        ^ {200. { ''id'' -> turnId. ''steps'' -> steps } asDictionary} ].
    index := packet at: ''index'' ifAbsent: [nil].
    (index isInteger and: [index between: 0 and: steps size - 1])
        ifFalse: [^ self error: ''bad-step'' code: 400].
    step := steps at: index + 1.
    ^ self audio: (step at: ''caption'') turn: turnId' }.

    { host. 'spoken: caption
    | input |
    input := (caption copyReplaceAll: ''∠'' with: ''角 '') copyReplaceAll: ''°'' with: ''度''.
    input := input copyReplaceAll: ''='' with: '' 等于 ''.
    input := input copyReplaceAll: ''**'' with: ''''.
    ^ input copyReplaceAll: ''`'' with: ''''' }.

    { host. 'requestFor: caption
    | input |
    input := { ''text'' -> (self spoken: caption). ''voice'' -> ''longanfengyue''.
        ''format'' -> ''mp3''. ''sample_rate'' -> 24000. ''language_hints'' -> #(''zh'').
        ''instruction'' -> ''请用自然亲切的普通话，像老师在学生身旁看着画板讲解。上下句连贯，提问后稍作停顿，给学生看图的时间，关键结论稍放慢。'' } asOrderedDictionary.
    ^ STONJSON toString: { ''model'' -> ''qwen-audio-3.0-tts-flash''. ''input'' -> input } asOrderedDictionary' }.

    { host. 'audio: caption turn: turnId
    | payload key mp3 status bytes |
    payload := self requestFor: caption.
    key := self keyFor: payload.
    mp3 := self directory / (key, ''.mp3'').
    mp3 isFile ifTrue: [
        (mp3 size between: 100 and: 4194304) ifFalse: [^ self error: ''speech-failed'' code: 502].
        bytes := mp3 binaryReadStreamDo: [:s | s upToEnd].
        ^ {200. {''id'' -> turnId. ''audio'' -> (ZnBase64Encoder new encode: bytes)} asDictionary} ].
    status := lock critical: [self enqueue: key payload: payload].
    status = #busy ifTrue: [^ self error: ''rate'' code: 429].
    status = #failed ifTrue: [^ self error: ''speech-failed'' code: 502].
    ^ {202. {''id'' -> turnId. ''status'' -> ''preparing''} asDictionary}' }.

    { host. 'enqueue: key payload: payload
    | now |
    now := Time millisecondClockValue.
    jobs keys do: [:id | | state |
        state := jobs at: id.
        (state isInteger and: [(Time millisecondsSince: state) > 15000]) ifTrue: [jobs removeKey: id] ].
    (jobs includesKey: key) ifTrue: [^ (jobs at: key) = #running ifTrue: [#running] ifFalse: [#failed]].
    (Time millisecondsSince: window) > 60000 ifTrue: [window := now. started := 0].
    (started >= 40 or: [(jobs values count: [:s | s = #running]) >= 6]) ifTrue: [^ #busy].
    self prepareSynthesisGate.
    started := started + 1.
    jobs at: key put: #running.
    [ | ok |
        ok := false.
        [ [gate critical: [self synthesize: payload key: key. ok := true]] on: Error do: [:e | nil] ]
            ensure: [lock critical: [ok ifTrue: [jobs removeKey: key ifAbsent: []]
                ifFalse: [jobs at: key put: Time millisecondClockValue]]] ]
        forkAt: Processor userBackgroundPriority named: ''Canvas voice synthesis''.
    ^ #running' }.

    { host. 'transport: args job: job seconds: seconds
    "Pass only fixed options and a generated job name to the shell. Start curl in the
     background so DNS, TLS and cloud latency cannot block the shared Pharo VM."
    | done command startedAt |
    done := self directory / (job, ''.done'').
    command := ''cd "$HOME/.cache/rewire/canvas-audio" || exit 1; umask 077; ( /usr/bin/curl -q --silent --fail --proto =https --connect-timeout 8 --max-time '',
        seconds asString, '' '', args, ''; echo $? > '', job, ''.exit; mv '', job, ''.exit '', job, ''.done ) </dev/null >/dev/null 2>&1 &''.
    (LibC system: command) = 0 ifFalse: [self error: ''Speech transport unavailable''].
    startedAt := Time millisecondClockValue.
    [done isFile] whileFalse: [
        (Time millisecondsSince: startedAt) > (seconds + 3 * 1000) ifTrue: [self error: ''Speech deadline''].
        (Delay forMilliseconds: 100) wait ].
    [done contents trimBoth = ''0'' ifFalse: [self error: ''Speech transfer failed'']]
        ensure: [done ensureDelete]' }.

    { host. 'downloadConfig: address
    "Only signed URLs on the expected OSS service. Never forward API headers to storage."
    | link url |
    link := (address beginsWith: ''http://'')
        ifTrue: [''https://'', (address allButFirst: 7)] ifFalse: [address].
    ((link beginsWith: ''https://'') and: [
        link size < 8192 and: [
        link allSatisfy: [:c | (c asciiValue between: 33 and: 126) and: [(''"\'' includes: c) not]] ] ])
        ifFalse: [self error: ''Invalid speech URL''].
    url := link asZnUrl.
    ((url host endsWith: ''.aliyuncs.com'') and: [url hasUsername not and: [url port isNil or: [url port = 443]]])
        ifFalse: [self error: ''Unexpected speech host''].
    ^ ''url = "'', link, ''"'', String lf' }.

    { host. 'synthesize: payload key: key
    | dir job input response config media address prefix dest |
    dir := self directory.
    dest := dir / (key, ''.mp3'').
    dest isFile ifTrue: [^ self].
    job := UUID new asString.
    input := dir / (job, ''.in'').
    response := dir / (job, ''.result'').
    config := dir / (job, ''.url'').
    media := dir / (job, ''.tmp'').
    [
        input writeStreamDo: [:s | s nextPutAll: payload].
        self transport: ''--config "$HOME/.config/rewire/canvas-voice.curl" --max-filesize 262144 --data-binary @'', job, ''.in --output '', job, ''.result''
            job: job seconds: 55.
        address := (((STONJSON fromString: response contents) at: ''output'') at: ''audio'') at: ''url''.
        config writeStreamDo: [:s | s nextPutAll: (self downloadConfig: address)].
        self transport: ''--config '', job, ''.url --max-filesize 4194304 --output '', job, ''.tmp'' job: job seconds: 25.
        (media size between: 100 and: 4194304) ifFalse: [self error: ''Invalid audio size''].
        prefix := media binaryReadStreamDo: [:s | s next: 3].
        (prefix = #[73 68 51] or: [prefix first = 255 and: [(prefix second bitAnd: 224) = 224]])
            ifFalse: [self error: ''Invalid MP3''].
        media moveTo: dest.
        media := nil
    ] ensure: [{input. response. config. media} do: [:f | f ifNotNil: [f isFile ifTrue: [f ensureDelete]]]]' }.

    { RwCanvasResponse. 'explain: steps
    "Optionally attach a spoken caption and zero or more existing figure IDs to each step."
    | total |
    (steps class == Array and: [steps size between: 1 and: 32]) ifFalse: [self error: ''Invalid step count''].
    total := 0.
    operation at: ''steps'' put: (steps collect: [:pair | | text ids |
        (pair class == Array and:[pair size = 2]) ifFalse: [self error: ''Expected a caption and figure IDs''].
        text := pair first. ids := pair second.
        (text isString and: [text trimBoth size between: 1 and: 200]) ifFalse: [self error: ''Invalid caption''].
        total := total + text size.
        (total <= 2400 and: [ids class == Array and: [ids size <= 12 and: [
            ids allSatisfy: [:id | id isString and: [id size between: 1 and: 128]] ] ] ])
            ifFalse: [self error: ''Invalid playback references''].
        { ''caption'' -> text trimBoth copy. ''focus'' -> (ids collect: [:s | s copy]) } asDictionary ]).
    ^ self' }.

    { host. 'scheduleCleanup
    "Once a day, prune only old generated manifests and audio in the private cache."
    | now |
    now := Date today.
    (self class propertyAt: #canvasSweepDay ifAbsent: [nil]) = now ifTrue: [^ self].
    self class propertyAt: #canvasSweepDay put: now.
    [ [ | expiry |
        expiry := DateAndTime now - 30 days.
        self directory files do: [:file |
            ((#(''json'' ''mp3'') includes: file extension) and: [
                file basenameWithoutExtension size = 64 and: [
                (file basenameWithoutExtension allSatisfy: [:c | ''0123456789abcdef'' includes: c]) and: [
                file modificationTime < expiry ] ] ]) ifTrue: [file ensureDelete] ] ]
      on: Error do: [:e | nil] ] forkAt: Processor userBackgroundPriority named: ''Canvas playback cache cleanup''' }
}.
changes := OrderedCollection new.
entries do: [:entry | | cls body selector old |
    cls := entry first. body := entry second withUnixLineEndings.
    selector := (cls compiler source:body; compile) selector.
    old := cls compiledMethodAt: selector ifAbsent:[nil].
    (old isNil or: [old sourceCode withUnixLineEndings ~= body]) ifTrue: [
        (old notNil and:[old protocolName ~= #'canvas-playback']) ifTrue:[self error:'Inspect ', selector].
        changes add:{cls. selector. old. body} ] ].
changes do: [:entry |
    (entry first compiledMethodAt:entry second ifAbsent:[nil]) == entry third ifFalse:[self error:'Changed during install'].
    (entry first compile:entry fourth classified:'canvas-playback') = entry second ifFalse:[self error:'Install failed'] ].
changes size
