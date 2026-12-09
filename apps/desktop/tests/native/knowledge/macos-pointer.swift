import ApplicationServices
import Foundation

// 系统鼠标经过原生标题栏命中检测；Renderer 注入事件不能验证可拖动区域。
guard AXIsProcessTrusted() else {
    fputs("Native pointer verification requires existing macOS accessibility access.\n", stderr)
    exit(77)
}
guard CommandLine.arguments.count == 4,
      let x = Double(CommandLine.arguments[1]),
      let y = Double(CommandLine.arguments[2]),
      let count = Int64(CommandLine.arguments[3]) else { exit(2) }
let point = CGPoint(x: x, y: y)
for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: kind,
                              mouseCursorPosition: point, mouseButton: .left) else { exit(3) }
    event.setIntegerValueField(.mouseEventClickState, value: count)
    event.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.04)
}
