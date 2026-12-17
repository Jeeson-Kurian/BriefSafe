Pod::Spec.new do |s|
  s.name           = 'BriefsafeOcr'
  s.version        = '0.1.0'
  s.summary        = 'On-device text recognition for BriefSafe (Apple Vision).'
  s.description    = 'Reads the text of a photographed letter with Apple Vision. Runs on the device.'
  s.author         = 'Jeeson Kurian'
  s.homepage       = 'https://github.com/Jeeson-Kurian/BriefSafe'
  s.license        = 'MIT'
  s.platforms      = {
    :ios => '17.0'
  }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
