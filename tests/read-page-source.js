const fs = require('fs')
const path = require('path')

// 标准版与大字版都注册同一个页面定义。源码断言检查两个入口实际调用的注册函数。
module.exports = function readPageSource(filename) {
  const full = path.join(path.dirname(filename), 'controller.js')
  const source = fs.readFileSync(full, 'utf8')
  return source.slice(source.indexOf('\n') + 1, source.lastIndexOf('\n}')).replace(/^  /gm, '')
}
