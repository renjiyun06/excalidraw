"Offline concurrency check. Only an anonymous service runs these jobs.
 The fake synthesizer signals entry and waits for permission to finish."
| probe service jobs mutex start release finish enqueue wait check |
probe := RwCanvasSpeech newAnonymousSubclass.
probe compile: 'synthesize: block key: key
    block value: key'.
service := probe new.
jobs := service instVarNamed: 'jobs'.
mutex := service instVarNamed: 'lock'.
check := [:flag :description | flag ifFalse: [self error: description]].
check value: (service instVarNamed: 'gate') class == Semaphore value: 'Fresh service is not parallel'.
"Exercise migration without touching any real queue."
service instVarNamed: 'gate' put: Mutex new.
jobs at: 'previous' put: #running.
mutex critical: [service prepareSynthesisGate].
check value: (service instVarNamed: 'gate') class == Mutex value: 'Replaced a busy gate'.
jobs removeKey: 'previous'.
start := Semaphore new.
release := Semaphore new.
finish := Semaphore new.
wait := [:sem | check value: (sem waitTimeoutMilliseconds: 1600) not value: 'Timed out waiting for fake speech'].
enqueue := [:id |
    mutex critical: [
        service enqueue: id payload: [:key |
            [start signal. release wait. key = 2 ifTrue: [self error: 'Simulated synthesis error']]
                ensure: [finish signal] ] ] ].
[
    1 to: 6 do: [:n | check value: (enqueue value:n) = #running value: 'Admission failed'].
    check value: (enqueue value:1) = #running value: 'Duplicate was not joined'.
    check value: (enqueue value:7) = #busy value: 'Queue limit missing'.
    check value: (service instVarNamed:'started') = 6 value: 'Duplicate counted'.
    wait value:start. wait value:start.
    check value: (start waitTimeoutMilliseconds:120) value:'More than two jobs entered'.
    4 timesRepeat: [
        release signal. wait value:finish. wait value:start.
        check value: (start waitTimeoutMilliseconds:30) value: 'Extra parallel job'].
    2 timesRepeat: [release signal. wait value:finish].
    100 timesRepeat: [
        (mutex critical: [jobs values includes:#running]) ifTrue:[(Delay forMilliseconds: 5) wait]].
    check value: (mutex critical:[jobs size=1 and: [(jobs at:2) isInteger]]) value:'Failure leaked a job'.
    check value: (enqueue value:2) = #failed value:'Failure cooldown missing'.
    check value: ((service instVarNamed:'gate') instVarNamed:'excessSignals') = 2 value:'Leaked permit'.
    service instVarNamed:'started' put:40.
    check value: (enqueue value:7) = #busy value:'Minute limit missing'.
] ensure: [8 timesRepeat:[release signal]].
'Passed two synthesis slots, queue and rate limits, duplicate coalescing, failure recovery and live migration'
