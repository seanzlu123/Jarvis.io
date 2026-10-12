import AVFoundation
import ExpoModulesCore

// EXPERIMENTAL: not compiled in the Windows implementation environment.
// AudioSessionOwner owns category/activation; this module never changes them.
public class JarvisAudioModule: Module {
  private let work = DispatchQueue(label: "jarvis.audio.output")
  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?
  private var generation = 0
  private var queuedFrames = 0
  private var serverDone = false
  private var rendered = false
  private var lastProgress = ProcessInfo.processInfo.systemUptime
  private var timer: DispatchSourceTimer?
  private var observers: [NSObjectProtocol] = []
  public func definition() -> ModuleDefinition {
    Name("JarvisAudio")
    Events("output", "audioEnvironment")
    Constants(["revision": "jarvis-pcm-experiment-1", "sampleRate": 24000, "channels": 1])
    OnCreate { [weak self] in self?.observeEnvironment() }
    OnDestroy { [weak self] in
      guard let self else { return }
      self.observers.forEach { NotificationCenter.default.removeObserver($0) }
      self.work.async { self.releaseOutput() }
    }
    AsyncFunction("begin") { (generation: Int) in
      try self.work.sync {
        self.releaseOutput()
        let engine = AVAudioEngine(), node = AVAudioPlayerNode()
        let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
        try engine.start()
        self.generation = generation; self.engine = engine; self.player = node
        self.queuedFrames = 0; self.serverDone = false; self.rendered = false
        self.lastProgress = ProcessInfo.processInfo.systemUptime; node.play(); self.startTimer()
      }
    }
    AsyncFunction("enqueue") { (generation: Int, sequence: Int, encoded: String) in
      try self.work.sync {
        guard generation == self.generation, let node = self.player else { throw SinkError("stale_generation") }
        guard let data = Data(base64Encoded: encoded), data.count > 0, data.count <= 1920, data.count % 2 == 0 else { throw SinkError("invalid_pcm") }
        let frames = data.count / 2
        guard self.queuedFrames + frames <= 48000 else { throw SinkError("output_queue_bound") }
        let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)), let channel = buffer.floatChannelData?[0] else { throw SinkError("buffer_allocation") }
        buffer.frameLength = AVAudioFrameCount(frames)
        data.withUnsafeBytes { raw in
          let bytes = raw.bindMemory(to: UInt8.self)
          for index in 0..<frames {
            let sample = Int16(bitPattern: UInt16(bytes[index * 2]) | UInt16(bytes[index * 2 + 1]) << 8)
            channel[index] = Float(sample) / 32768.0
          }
        }
        self.queuedFrames += frames; self.lastProgress = ProcessInfo.processInfo.systemUptime
        self.sendEvent("output", ["stage": "scheduled", "generation": generation, "sequence": sequence, "queuedFrames": self.queuedFrames])
        node.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
          // Only dispatch accounting from the render callback; no file/network work.
          self?.work.async {
            guard let self, generation == self.generation else { return }
            self.queuedFrames -= frames; self.lastProgress = ProcessInfo.processInfo.systemUptime
            self.sendEvent("output", ["stage": "consumed", "generation": generation, "sequence": sequence, "queuedFrames": self.queuedFrames])
            self.finishIfReady()
          }
        }
      }
    }
    AsyncFunction("end") { (generation: Int) in
      self.work.sync { if generation == self.generation { self.serverDone = true; self.finishIfReady() } }
    }
    AsyncFunction("cancel") { (generation: Int) in
      self.work.sync { if generation == self.generation { self.releaseOutput() } }
    }
    AsyncFunction("environment") { () -> [String: Any] in
      let session = AVAudioSession.sharedInstance()
      return ["category": session.category.rawValue, "mode": session.mode.rawValue,
        "sampleRate": session.sampleRate, "outputLatencySeconds": session.outputLatency,
        "inputPorts": session.currentRoute.inputs.map { $0.portType.rawValue },
        "outputPorts": session.currentRoute.outputs.map { $0.portType.rawValue }]
    }
  }
  private func startTimer() {
    let source = DispatchSource.makeTimerSource(queue: work)
    source.schedule(deadline: .now(), repeating: .milliseconds(20))
    source.setEventHandler { [weak self] in
      guard let self, let node = self.player else { return }
      if !self.rendered, self.queuedFrames > 0,
         let time = node.lastRenderTime, time.isHostTimeValid,
         let position = node.playerTime(forNodeTime: time), position.sampleTime > 0 {
        self.rendered = true
        self.sendEvent("output", ["stage": "firstRender", "generation": self.generation,
          "hostSeconds": AVAudioTime.seconds(forHostTime: time.hostTime),
          "samplePosition": position.sampleTime, "clockDomain": "native_host_seconds"])
      }
      if (self.rendered || self.queuedFrames > 0) && ProcessInfo.processInfo.systemUptime - self.lastProgress > 8 {
        self.sendEvent("output", ["stage": "error", "generation": self.generation, "reason": "output_progress_timeout"])
        self.releaseOutput()
      }
    }
    timer = source; source.resume()
  }
  private func finishIfReady() {
    if serverDone && queuedFrames == 0 {
      sendEvent("output", ["stage": "complete", "generation": generation]); releaseOutput()
    }
  }
  private func releaseOutput() {
    timer?.cancel(); timer = nil; generation = 0
    player?.stop(); engine?.stop(); player = nil; engine = nil
    queuedFrames = 0; serverDone = false; rendered = false
  }
  private func observeEnvironment() {
    for (notification, stage) in [(AVAudioSession.interruptionNotification, "interruption"),
      (AVAudioSession.routeChangeNotification, "routeChanged"),
      (AVAudioSession.mediaServicesWereResetNotification, "mediaServicesReset")] {
      observers.append(NotificationCenter.default.addObserver(forName: notification, object: nil, queue: nil) { [weak self] event in
        var metadata: [String: Any] = ["stage": stage]
        if let reason = event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt { metadata["reason"] = reason }
        self?.sendEvent("audioEnvironment", metadata)
      })
    }
  }
}
private final class SinkError: GenericException<String> { override var reason: String { param } }
