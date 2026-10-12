Pod::Spec.new do |s|
  s.name = 'JarvisAudio'
  s.version = '0.1.0'
  s.summary = 'Isolated experimental PCM sink and audio observations'
  s.description = 'No assistant logic or audio-session category ownership.'
  s.license = { :type => 'MIT' }
  s.author = 'Jarvis.io'
  s.homepage = 'https://github.com/seanzlu123/Jarvis.io'
  s.platforms = { :ios => '16.4' }
  s.source = { :git => 'https://github.com/seanzlu123/Jarvis.io' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,mm,swift}'
  s.swift_version = '5.9'
end
