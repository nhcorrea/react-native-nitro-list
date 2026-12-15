require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "NitroList"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]

  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :git => package["repository"], :tag => "#{s.version}" }

  s.source_files = [
    "ios/**/*.{swift,h,hpp,m,mm}",
    "cpp/*.{hpp,cpp}",
  ]
  s.public_header_files = [
    "ios/NLTemplateRegistry.h",
  ]
  s.private_header_files = [
    "ios/HybridNitroListNativeHost.hpp",
    "ios/NitroNativeTemplateEngine.h",
    "ios/NLTemplateCanvasCell.h",
    "cpp/*.hpp",
  ]

  load 'nitrogen/generated/ios/NitroList+autolinking.rb'
  add_nitrogen_files(s)

  s.frameworks = ['CoreText', 'ImageIO']
  s.dependency 'React-jsi'
  s.dependency 'React-callinvoker'
  install_modules_dependencies(s)
end
