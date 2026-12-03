function toNumber(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : (fallback == null ? 0 : fallback)
}

function round2(value) {
  return Math.round((toNumber(value) + Number.EPSILON) * 100) / 100
}

function startOfDay(ts) {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function calcMargin(costPrice, salePrice) {
  const cost = toNumber(costPrice)
  const sale = toNumber(salePrice)
  const profit = round2(sale - cost)
  const rate = sale === 0 ? 0 : round2((profit / sale) * 100)
  return { profit, rate }
}

function uniqueSpecs(list) {
  const seen = {}
  const out = []
  ;(list || []).forEach(function (item) {
    const value = String(item || '').trim()
    if (!value || seen[value]) return
    seen[value] = true
    out.push(value)
  })
  return out
}

function specKey(color, size) {
  return String(color || '').trim() + '\u0001' + String(size || '').trim()
}

function specText(color, size) {
  const parts = []
  if (String(color || '').trim()) parts.push(String(color).trim())
  if (String(size || '').trim()) parts.push(String(size).trim())
  return parts.join(' · ')
}

function specParts(item, product) {
  const parts = []
  const axis1 = String(item && item.color || '').trim()
  const axis2 = String(item && item.size || '').trim()
  if (axis1) {
    parts.push({
      name: product ? specAxis1Name(product) : '',
      value: axis1
    })
  }
  if (axis2) {
    parts.push({
      name: product ? specAxis2Name(product) : '',
      value: axis2
    })
  }
  return parts
}

function specLabelText(parts) {
  return (parts || []).map(function (part) {
    if (part.name) return part.name + ' ' + part.value
    return part.value
  }).join(' · ')
}

function productHasSpecs(product) {
  return !!(product && ((product.colors && product.colors.length) || (product.sizes && product.sizes.length)))
}

function specAxisName(value, fallback) {
  const name = String(value || '').trim()
  return name || fallback
}

function specAxis1Name(product) {
  return specAxisName(product && product.specAxis1, '规格一')
}

function specAxis2Name(product) {
  return specAxisName(product && product.specAxis2, '规格二')
}

function blankStockLabel() {
  return '待加工'
}

function specSelectHint(product) {
  const needColor = !!(product && product.colors && product.colors.length)
  const needSize = !!(product && product.sizes && product.sizes.length)
  const axis1 = specAxis1Name(product)
  const axis2 = specAxis2Name(product)
  if (needColor && needSize) return '请选择' + axis1 + '和' + axis2
  if (needColor) return '请选择' + axis1
  if (needSize) return '请选择' + axis2
  return ''
}

function skuCombos(colors, sizes) {
  const colorList = uniqueSpecs(colors)
  const sizeList = uniqueSpecs(sizes)
  if (!colorList.length && !sizeList.length) return []
  const c = colorList.length ? colorList : ['']
  const s = sizeList.length ? sizeList : ['']
  const out = []
  c.forEach(function (color) {
    s.forEach(function (size) {
      out.push({ color: color, size: size })
    })
  })
  return out
}

function skusOfProduct(skus, productId) {
  return (skus || []).filter(function (item) {
    return item.productId === productId
  })
}

function findSkuBySpec(skus, productId, color, size) {
  const key = specKey(color, size)
  return skusOfProduct(skus, productId).find(function (item) {
    return !item.isBlank && specKey(item.color, item.size) === key
  }) || null
}

function isBlankProcess(product) {
  return !!(product && product.blankProcess && productHasSpecs(product))
}

function specKindTag(product) {
  if (isBlankProcess(product)) return '待加工'
  if (productHasSpecs(product)) return '分规格现货'
  return ''
}

function isBlankSku(sku) {
  return !!(sku && sku.isBlank)
}

function findBlankSku(skus, productId) {
  return skusOfProduct(skus, productId).find(function (item) {
    return item.isBlank
  }) || null
}

function cloneList(list) {
  return (list || []).map(function (item) {
    return Object.assign({}, item)
  })
}

function recordLines(record) {
  return (record && Array.isArray(record.lines)) ? record.lines : []
}

function firstLine(record) {
  return recordLines(record)[0] || {}
}

function sumBy(list, key) {
  return round2((list || []).reduce(function (sum, item) {
    return sum + toNumber(item[key])
  }, 0))
}

function returnableQty(saleLine) {
  if (!saleLine) return 0
  return round2(toNumber(saleLine.qty) - toNumber(saleLine.returnedQty))
}

function addSkuStock(skuList, skuId, qty, now, costPrice, product) {
  const skuIndex = skuList.findIndex(function (item) {
    return item.id === skuId
  })
  if (skuIndex < 0) {
    throw new Error('规格不存在')
  }
  const sku = Object.assign({}, skuList[skuIndex])
  const delta = round2(qty)
  const nextStock = round2(sku.stock + delta)
  if (nextStock < 0) {
    throw new Error(stockLabel(product || { name: '' }, sku) + ' 库存不足，当前库存 ' + sku.stock)
  }
  if (delta > 0 && costPrice != null && nextStock > 0) {
    sku.costPrice = round2((toNumber(sku.stock) * toNumber(sku.costPrice) + delta * toNumber(costPrice)) / nextStock)
  }
  sku.stock = nextStock
  sku.updatedAt = now
  skuList[skuIndex] = sku
  return sku
}

function restoreAllocations(skuList, allocations, now, product) {
  ;(allocations || []).forEach(function (row) {
    addSkuStock(skuList, row.skuId, row.qty, now, null, product)
  })
}

function resolveSaleSpec(product, skus, payload) {
  if (payload.skuId) {
    const sku = (skus || []).find(function (item) {
      return item.id === payload.skuId
    })
    if (!sku || sku.productId !== product.id || sku.isBlank) {
      throw new Error(specSelectHint(product) || '请选择规格')
    }
    return { color: sku.color, size: sku.size, sku: sku }
  }
  const color = String(payload.color || '').trim()
  const size = String(payload.size || '').trim()
  const needColor = !!(product.colors && product.colors.length)
  const needSize = !!(product.sizes && product.sizes.length)
  if ((needColor && !color) || (needSize && !size)) {
    throw new Error(specSelectHint(product) || '请选择规格')
  }
  const sku = findSkuBySpec(skus, product.id, color, size)
  if (!sku) {
    throw new Error('规格不存在')
  }
  return { color: sku.color, size: sku.size, sku: sku }
}

function allocateBlankLine(product, skuList, color, size, qty, now) {
  const allocations = []
  let left = round2(qty)
  const ready = findSkuBySpec(skuList, product.id, color, size)
  if (!ready) {
    throw new Error('规格不存在')
  }
  const takeReady = round2(Math.min(toNumber(ready.stock), left))
  if (takeReady > 0) {
    const costPrice = ready.costPrice
    addSkuStock(skuList, ready.id, -takeReady, now, null, product)
    allocations.push({
      skuId: ready.id,
      qty: takeReady,
      source: 'ready',
      color: ready.color,
      size: ready.size,
      costPrice: costPrice
    })
    left = round2(left - takeReady)
  }
  if (left > 0) {
    const blank = findBlankSku(skuList, product.id)
    if (!blank) {
      throw new Error('待加工库存不存在')
    }
    const takeBlank = round2(Math.min(toNumber(blank.stock), left))
    if (takeBlank > 0) {
      const costPrice = blank.costPrice
      addSkuStock(skuList, blank.id, -takeBlank, now, null, product)
      allocations.push({
        skuId: blank.id,
        qty: takeBlank,
        source: 'blank',
        color: '',
        size: '',
        costPrice: costPrice
      })
      left = round2(left - takeBlank)
    }
  }
  if (left > 0) {
    throw new Error(product.name + ' ' + specText(color, size) + ' 库存不足，可出 ' + round2(qty - left))
  }
  const costSum = allocations.reduce(function (sum, item) {
    return sum + toNumber(item.costPrice) * toNumber(item.qty)
  }, 0)
  return {
    allocations: allocations,
    costPrice: round2(costSum / qty),
    skuId: ready.id,
    color: ready.color,
    size: ready.size,
    skuCode: product.sku
  }
}

function blankAvailability(product, skus, color, size, reservedItems) {
  const working = cloneList(skus)
  try {
    ;(reservedItems || []).forEach(function (item) {
      if (item.productId !== product.id) return
      const spec = resolveSaleSpec(product, working, item)
      allocateBlankLine(product, working, spec.color, spec.size, round2(item.qty), 0)
    })
  } catch (error) {
    return { total: 0, ready: 0, blank: 0 }
  }
  const ready = findSkuBySpec(working, product.id, color, size)
  const blank = findBlankSku(working, product.id)
  const readyQty = round2(ready ? ready.stock : 0)
  const blankQty = round2(blank ? blank.stock : 0)
  return {
    total: round2(readyQty + blankQty),
    ready: readyQty,
    blank: blankQty
  }
}

function assertSaleItems(products, skus, items) {
  let workingProducts = cloneList(products)
  let workingSkus = cloneList(skus)
  ;(items || []).forEach(function (item) {
    const consumed = consumeSaleLine(workingProducts, workingSkus, item, 0)
    workingProducts = consumed.products
    workingSkus = consumed.skus
  })
}

function consumeSaleLine(products, skus, payload, now) {
  const qty = round2(payload.qty)
  const index = products.findIndex(function (item) {
    return item.id === payload.productId
  })
  if (index < 0) {
    throw new Error('商品不存在')
  }

  const product = Object.assign({}, products[index])
  const skuList = (skus || []).slice()
  let costPrice = product.costPrice
  let skuCode = product.sku
  let skuId = ''
  let color = ''
  let size = ''
  let allocations = []

  if (isBlankProcess(product)) {
    const spec = resolveSaleSpec(product, skuList, payload)
    const allocated = allocateBlankLine(product, skuList, spec.color, spec.size, qty, now)
    allocations = allocated.allocations
    costPrice = allocated.costPrice
    skuId = allocated.skuId
    color = allocated.color
    size = allocated.size
    skuCode = allocated.skuCode
    product.stock = productStockFromSkus(skuList, product.id)
  } else if (productHasSpecs(product)) {
    const spec = resolveSaleSpec(product, skuList, payload)
    if (spec.sku.stock < qty) {
      throw new Error(product.name + ' ' + specText(spec.sku.color, spec.sku.size) + ' 库存不足，当前库存 ' + spec.sku.stock)
    }
    const sku = Object.assign({}, spec.sku)
    sku.stock = round2(sku.stock - qty)
    sku.updatedAt = now
    const skuIndex = skuList.findIndex(function (item) {
      return item.id === sku.id
    })
    skuList[skuIndex] = sku
    product.stock = productStockFromSkus(skuList, product.id)
    costPrice = sku.costPrice
    skuCode = product.sku
    skuId = sku.id
    color = sku.color
    size = sku.size
  } else {
    if (product.stock < qty) {
      throw new Error(product.name + ' 库存不足，当前库存 ' + product.stock)
    }
    product.stock = round2(product.stock - qty)
  }

  product.updatedAt = now
  const nextProducts = products.slice()
  nextProducts[index] = product
  return {
    products: nextProducts,
    skus: skuList,
    product: product,
    costPrice: costPrice,
    skuCode: skuCode,
    skuId: skuId,
    color: color,
    size: size,
    allocations: allocations
  }
}

function productStockFromSkus(skus, productId) {
  return round2(skusOfProduct(skus, productId).reduce(function (sum, item) {
    return sum + toNumber(item.stock)
  }, 0))
}

function isLowStock(product, skus) {
  if (isBlankProcess(product) && Array.isArray(skus)) {
    const blank = findBlankSku(skus, product.id)
    if (blank) {
      return toNumber(blank.stock) <= toNumber(product.alertQty)
    }
  }
  if (productHasSpecs(product) && Array.isArray(skus)) {
    const list = skusOfProduct(skus, product.id).filter(function (item) {
      return !item.isBlank
    })
    if (list.length) {
      return list.some(function (sku) {
        return toNumber(sku.stock) <= toNumber(sku.alertQty)
      })
    }
  }
  return toNumber(product.stock) <= toNumber(product.alertQty)
}

function skuSummaryText(product, skus) {
  const list = skusOfProduct(skus, product.id)
  if (!list.length) return ''
  const parts = []
  if (isBlankProcess(product)) {
    const blank = findBlankSku(skus, product.id)
    parts.push(blankStockLabel() + ' ' + (blank ? blank.stock : 0))
    list.forEach(function (item) {
      if (item.isBlank || toNumber(item.stock) <= 0) return
      parts.push(specText(item.color, item.size) + ' ' + item.stock)
    })
  } else {
    list.forEach(function (item) {
      parts.push(specText(item.color, item.size) + ' ' + item.stock)
    })
  }
  const head = parts.slice(0, 4).join(' · ')
  return parts.length > 4 ? head + ' …' : head
}

function createSku(input, now, id) {
  const productId = String(input.productId || '')
  if (!productId) {
    throw new Error('商品不存在')
  }
  const isBlank = !!input.isBlank
  const color = isBlank ? '' : String(input.color || '').trim()
  const size = isBlank ? '' : String(input.size || '').trim()
  if (!isBlank && !color && !size) {
    throw new Error('请填写规格')
  }

  const costPrice = round2(input.costPrice)
  const salePrice = round2(input.salePrice)
  if (costPrice < 0 || salePrice < 0) {
    throw new Error('价格不能为负数')
  }

  const stock = round2(input.stock)
  if (stock < 0) {
    throw new Error('库存不能为负数')
  }

  const alertQty = input.alertQty === '' || input.alertQty == null
    ? 5
    : round2(input.alertQty)
  if (alertQty < 0) {
    throw new Error('预警数量不能为负数')
  }

  return {
    id: id,
    productId: productId,
    color: color,
    size: size,
    // **规格级没有货号**：一个货号对应一个商品，条码才对应到规格
    // （2026-09-01 裁定）。所以这里只留 barcode，货号一律读 product.sku。
    barcode: String(input.barcode || '').trim(),
    costPrice: costPrice,
    salePrice: salePrice,
    stock: stock,
    alertQty: alertQty,
    isBlank: isBlank,
    createdAt: now,
    updatedAt: now
  }
}

function updateSku(existing, input, now) {
  if (!existing) {
    throw new Error('规格不存在')
  }
  const next = createSku({
    productId: existing.productId,
    isBlank: existing.isBlank,
    color: existing.isBlank ? '' : (input.color != null ? input.color : existing.color),
    size: existing.isBlank ? '' : (input.size != null ? input.size : existing.size),
    barcode: input.barcode != null ? input.barcode : existing.barcode,
    costPrice: input.costPrice != null ? input.costPrice : existing.costPrice,
    salePrice: input.salePrice != null ? input.salePrice : existing.salePrice,
    stock: existing.stock,
    alertQty: input.alertQty != null ? input.alertQty : existing.alertQty
  }, now, existing.id)
  next.createdAt = existing.createdAt
  next.stock = existing.stock
  return next
}

function applyProductSkus(product, allSkus, skuInputs, now, nextId) {
  const existing = skusOfProduct(allSkus, product.id)
  if (!productHasSpecs(product)) {
    const nextProduct = Object.assign({}, product, { blankProcess: false })
    if (existing.length) {
      nextProduct.stock = productStockFromSkus(existing, product.id)
      nextProduct.updatedAt = now
    }
    return {
      product: nextProduct,
      skus: (allSkus || []).filter(function (item) {
        return item.productId !== product.id
      })
    }
  }

  const combos = skuCombos(product.colors, product.sizes)
  const inputList = skuInputs == null ? existing : skuInputs
  const blankProcess = isBlankProcess(product)
  const existingBlank = existing.find(function (item) {
    return item.isBlank
  })

  if (!blankProcess && existingBlank && toNumber(existingBlank.stock) > 0) {
    throw new Error('还有待加工库存，不能改成分规格现货')
  }

  existing.forEach(function (old) {
    if (old.isBlank) return
    const kept = combos.some(function (combo) {
      return specKey(combo.color, combo.size) === specKey(old.color, old.size)
    })
    if (!kept && toNumber(old.stock) > 0) {
      throw new Error('「' + specText(old.color, old.size) + '」还有库存，不能删除该规格')
    }
  })

  let nextForProduct = combos.map(function (combo) {
    const key = specKey(combo.color, combo.size)
    const row = inputList.find(function (item) {
      return !item.isBlank && specKey(item.color, item.size) === key
    })
    const prev = existing.find(function (item) {
      return !item.isBlank && specKey(item.color, item.size) === key
    })
    const payload = {
      productId: product.id,
      color: combo.color,
      size: combo.size,
      barcode: row && row.barcode != null ? row.barcode : (prev ? prev.barcode : ''),
      costPrice: row && row.costPrice != null ? row.costPrice : (prev ? prev.costPrice : product.costPrice),
      salePrice: row && row.salePrice != null ? row.salePrice : (prev ? prev.salePrice : product.salePrice),
      stock: prev ? prev.stock : (row && row.stock != null ? row.stock : 0),
      alertQty: blankProcess
        ? 0
        : (row && row.alertQty != null ? row.alertQty : (prev ? prev.alertQty : product.alertQty))
    }
    if (prev) {
      return updateSku(prev, payload, now)
    }
    return createSku(payload, now, nextId())
  })

  if (blankProcess) {
    const blankStock = existingBlank
      ? existingBlank.stock
      : (!existing.filter(function (item) { return !item.isBlank }).length ? round2(product.stock) : 0)
    const blankPayload = {
      productId: product.id,
      isBlank: true,
      color: '',
      size: '',
      costPrice: existingBlank ? existingBlank.costPrice : product.costPrice,
      salePrice: product.salePrice,
      stock: blankStock,
      alertQty: product.alertQty
    }
    const blankSku = existingBlank
      ? updateSku(existingBlank, blankPayload, now)
      : createSku(blankPayload, now, nextId())
    blankSku.stock = blankStock
    nextForProduct = [blankSku].concat(nextForProduct)
  } else if (!existing.filter(function (item) { return !item.isBlank }).length && toNumber(product.stock) > 0) {
    const hasAny = nextForProduct.some(function (item) {
      return toNumber(item.stock) > 0
    })
    if (!hasAny) {
      nextForProduct[0].stock = round2(product.stock)
    }
  }

  const nextProduct = Object.assign({}, product, {
    stock: round2(nextForProduct.reduce(function (sum, item) {
      return sum + toNumber(item.stock)
    }, 0)),
    updatedAt: now
  })

  return {
    product: nextProduct,
    skus: (allSkus || []).filter(function (item) {
      return item.productId !== product.id
    }).concat(nextForProduct)
  }
}

function createProduct(input, now, id) {
  const name = String(input.name || '').trim()
  if (!name) {
    throw new Error('请填写商品名称')
  }

  const costPrice = round2(input.costPrice)
  const salePrice = round2(input.salePrice)
  if (costPrice < 0 || salePrice < 0) {
    throw new Error('价格不能为负数')
  }

  const stock = round2(input.stock)
  if (stock < 0) {
    throw new Error('库存不能为负数')
  }

  const alertQty = input.alertQty === '' || input.alertQty == null
    ? 5
    : round2(input.alertQty)
  if (alertQty < 0) {
    throw new Error('预警数量不能为负数')
  }

  const colors = uniqueSpecs(input.colors)
  const sizes = uniqueSpecs(input.sizes)
  const hasSpecs = !!(colors.length || sizes.length)
  if (input.blankProcess && !hasSpecs) {
    throw new Error('待加工请添加规格')
  }

  // 商品图：云存储 fileID（cloud://<env>.<bucket>/shops/<shopId>/products/<uid>.jpg），
  // 空串 = 无图。老数据没有 image 字段，读端自行兜底，不做迁移。
  // fileID 正常约 100 字符，512 只是防滥用上限，不是刻度。
  const image = String(input.image || '').trim()
  if (image.length > 512) {
    throw new Error('商品图地址过长')
  }

  return {
    id: id,
    name: name,
    sku: String(input.sku || '').trim(),
    barcode: String(input.barcode || '').trim(),
    image: image,
    costPrice: costPrice,
    salePrice: salePrice,
    stock: stock,
    alertQty: alertQty,
    colors: colors,
    sizes: sizes,
    specAxis1: hasSpecs ? String(input.specAxis1 || '').trim() : '',
    specAxis2: hasSpecs ? String(input.specAxis2 || '').trim() : '',
    blankProcess: hasSpecs && !!input.blankProcess,
    sharedPrice: hasSpecs && input.sharedPrice !== false,
    createdAt: now,
    updatedAt: now
  }
}

function updateProduct(existing, input, now) {
  if (!existing) {
    throw new Error('商品不存在')
  }
  const next = createProduct({
    name: input.name,
    sku: input.sku,
    barcode: input.barcode,
    // image 是可选字段：payload 不带时沿用 existing 的图（colors / specAxis1 等
    // 可选字段同款透传风格），带空串就是显式清除。
    image: input.image != null ? input.image : existing.image,
    costPrice: input.costPrice,
    salePrice: input.salePrice,
    alertQty: input.alertQty,
    stock: existing.stock,
    colors: input.colors != null ? input.colors : existing.colors,
    sizes: input.sizes != null ? input.sizes : existing.sizes,
    specAxis1: input.specAxis1 != null ? input.specAxis1 : existing.specAxis1,
    specAxis2: input.specAxis2 != null ? input.specAxis2 : existing.specAxis2,
    blankProcess: input.blankProcess != null ? input.blankProcess : existing.blankProcess,
    sharedPrice: input.sharedPrice != null ? input.sharedPrice : existing.sharedPrice
  }, now, existing.id)
  next.createdAt = existing.createdAt
  next.stock = existing.stock
  return next
}

function applyPurchase(products, records, payload, now, id, skus) {
  const itemized = Array.isArray(payload.items)
  const items = itemized ? payload.items : [payload]
  if (!items.length) throw new Error('请添加进货商品')
  let nextProducts = products
  let nextSkus = skus || []
  const ids = new Set()
  const lines = items.map(function (item, index) {
    const lineId = String((item && item.lineId) || (items.length === 1 ? id : id + '-' + (index + 1)))
    if (ids.has(lineId)) throw new Error('进货明细重复')
    ids.add(lineId)
    const applied = receivePurchaseLine(nextProducts, nextSkus, item, now, lineId, itemized)
    nextProducts = applied.products
    nextSkus = applied.skus
    return applied.line
  })
  const record = {
    id: id, type: 'in', amount: sumBy(lines, 'amount'), profit: 0,
    remark: String(payload.remark || '').trim(), createdAt: now, lines: lines
  }
  if (itemized) record.purchaseKind = 'items'
  return { products: nextProducts, skus: nextSkus, records: [record].concat(records), record: record }
}

function receivePurchaseLine(products, skus, payload, now, id, itemized) {
  if (!payload || payload.unitPrice == null || !Number.isFinite(Number(payload.unitPrice)) || payload.unitPrice === '') {
    throw new Error('请填写有效进价')
  }
  const qty = round2(payload.qty)
  const unitPrice = round2(payload.unitPrice)
  if (qty <= 0) {
    throw new Error('进货数量必须大于 0')
  }
  if (unitPrice < 0) {
    throw new Error('进价不能为负数')
  }

  const index = products.findIndex(function (item) {
    return item.id === payload.productId
  })
  if (index < 0) {
    throw new Error('商品不存在')
  }

  const product = Object.assign({}, products[index])
  const skuList = (skus || []).slice()
  const line = {
    lineId: id,
    productId: product.id,
    productName: product.name,
    sku: product.sku,
    skuId: '',
    color: '',
    size: '',
    qty: qty,
    unitPrice: unitPrice,
    costPrice: unitPrice,
    amount: round2(qty * unitPrice),
    profit: 0
  }
  if (itemized) {
    const target = payload.target
    if (target && ['blank', 'sku', 'product'].indexOf(target) < 0) throw new Error('请选择入库位置')
    if (target === 'product' && productHasSpecs(product)) throw new Error('请选择入库位置')
    if (target === 'blank' && !isBlankProcess(product)) throw new Error('此商品没有待加工库存')
    if (target === 'sku' && (!productHasSpecs(product) || !payload.skuId)) throw new Error('请选择成品规格')
    if (!productHasSpecs(product) && payload.skuId) throw new Error('规格不存在')
  }

  const blank = isBlankProcess(product) ? findBlankSku(skuList, product.id) : null
  if (isBlankProcess(product) && (!itemized || payload.target === 'blank' || !payload.skuId ||
    (payload.target !== 'sku' && blank && payload.skuId === blank.id))) {
    if (!blank) {
      throw new Error('待加工库存不存在')
    }
    if (itemized && payload.skuId && payload.skuId !== blank.id) throw new Error('待加工库存不匹配')
    const sku = Object.assign({}, blank)
    line.beforeStock = sku.stock
    line.beforeCost = sku.costPrice
    sku.stock = round2(sku.stock + qty)
    sku.costPrice = unitPrice
    sku.updatedAt = now
    const skuIndex = skuList.findIndex(function (item) {
      return item.id === blank.id
    })
    skuList[skuIndex] = sku
    product.stock = productStockFromSkus(skuList, product.id)
    product.costPrice = unitPrice
    product.updatedAt = now
    line.skuId = sku.id
    line.sku = product.sku
    line.costPrice = unitPrice
  } else if (productHasSpecs(product)) {
    if (!payload.skuId) {
      throw new Error(specSelectHint(product))
    }
    const skuIndex = skuList.findIndex(function (item) {
      return item.id === payload.skuId
    })
    if (skuIndex < 0 || skuList[skuIndex].productId !== product.id) {
      throw new Error('规格不存在')
    }
    const sku = Object.assign({}, skuList[skuIndex])
    if (sku.isBlank && payload.target === 'sku') throw new Error('请选择成品规格')
    line.beforeStock = sku.stock
    line.beforeCost = sku.costPrice
    sku.stock = round2(sku.stock + qty)
    sku.costPrice = unitPrice
    sku.updatedAt = now
    skuList[skuIndex] = sku
    product.stock = productStockFromSkus(skuList, product.id)
    product.updatedAt = now
    line.skuId = sku.id
    line.color = sku.color
    line.size = sku.size
    line.sku = product.sku
    line.costPrice = unitPrice
  } else {
    line.beforeStock = product.stock
    line.beforeCost = product.costPrice
    product.stock = round2(product.stock + qty)
    product.costPrice = unitPrice
    product.updatedAt = now
  }

  const nextProducts = products.slice()
  nextProducts[index] = product

  return {
    products: nextProducts,
    skus: skuList,
    line: line
  }
}

// 店铺名称的唯一一份校验：建店（ledger-core 的 createShop）、改名（renameShop）、
// 以及内存模式（utils/store.js 的 memoryCall）三处共用它。
// 放在本文件是因为它是客户端与云函数唯一的共享通道：npm run sync:ledger-inventory
// 逐字复制到 cloudfunctions/ledger/inventory.js，tests/ledger.test.js 开头那条
// 逐字相等断言盯着这份复制。分成三份常量的话，改名拦得下来的名字建店照样进得去。
//
// 上限 16 的来历（**不是拍脑袋，改它要重新算这一串**）：店名印在送货单抬头上
// （utils/slip-image.js 的 layoutSlip：pushText(shopName, pageWidth / 2, y, FONT.title, …)），
// 标题 88px、居中、**不折行也不缩字**；画布最窄 WIDTH = 1700、左右各 PAD = 36，
// 内容宽 1628，一个汉字按 88px 算只放得下 18 个。扣掉真机字体与估算的出入
// （同文件 MEASURE_SLACK = 1.04）之后取 16，是有余量的整数。
//
// 用 String.length 而不是按码点数：与 normalizeDisplayName（'称呼最多 32 个字'）同口径，
// 对 emoji 这类代理对偏严——而偏严的那一侧正是送货单需要的。
const SHOP_NAME_MAX = 16

function normalizeShopName(value) {
  const name = String(value == null ? '' : value).trim()
  if (!name) {
    throw new Error('请填写店铺名称')
  }
  if (name.length > SHOP_NAME_MAX) {
    throw new Error('店铺名称最多 ' + SHOP_NAME_MAX + ' 个字')
  }
  return name
}

function createCustomer(input, now, id) {
  const name = String(input.name || '').trim()
  if (!name) {
    throw new Error('请填写客户名称')
  }

  return {
    id: id,
    name: name,
    phone: String(input.phone || '').trim(),
    address: String(input.address || '').trim(),
    remark: String(input.remark || '').trim(),
    lastSaleAt: toNumber(input.lastSaleAt),
    createdAt: now,
    updatedAt: now
  }
}

function updateCustomer(existing, input, now) {
  if (!existing) {
    throw new Error('客户不存在')
  }
  const next = createCustomer({
    name: input.name,
    phone: input.phone,
    address: input.address,
    remark: input.remark,
    lastSaleAt: existing.lastSaleAt
  }, now, existing.id)
  next.createdAt = existing.createdAt
  return next
}

function filterCustomers(customers, keyword) {
  const query = String(keyword || '').trim().toLowerCase()
  if (!query) {
    return customers.slice()
  }
  return customers.filter(function (item) {
    return item.name.toLowerCase().indexOf(query) >= 0
      || (item.phone && item.phone.toLowerCase().indexOf(query) >= 0)
      || (item.address && item.address.toLowerCase().indexOf(query) >= 0)
  })
}

function sortCustomers(customers) {
  return customers.slice().sort(function (a, b) {
    const saleDiff = toNumber(b.lastSaleAt) - toNumber(a.lastSaleAt)
    if (saleDiff) return saleDiff
    return toNumber(b.updatedAt) - toNumber(a.updatedAt)
  })
}

function normalizeProductKind(value, hasSpecs) {
  if (value === 'plain' || value === 'blank' || value === 'finished') return value
  return hasSpecs ? 'finished' : 'plain'
}

function categoryKindTag(category) {
  if (category && category.productKind === 'blank') return '待加工'
  if (category && category.productKind === 'finished') return '分规格现货'
  return '普通'
}

function skuPricesMatch(skus) {
  const rows = (skus || []).filter(function (item) {
    return !isBlankSku(item)
  })
  if (rows.length <= 1) return true
  const cost = round2(rows[0].costPrice)
  const sale = round2(rows[0].salePrice)
  return rows.every(function (item) {
    return round2(item.costPrice) === cost && round2(item.salePrice) === sale
  })
}

function createCategory(input, now, id) {
  const name = String(input.name || '').trim()
  if (!name) {
    throw new Error('请填写种类名称')
  }

  const colors = uniqueSpecs(input.colors)
  const sizes = uniqueSpecs(input.sizes)
  const hasSpecs = !!(colors.length || sizes.length)
  const productKind = normalizeProductKind(input.productKind, hasSpecs)
  if (productKind !== 'plain' && !hasSpecs) {
    throw new Error('请添加规格')
  }
  if (productKind === 'blank' && !hasSpecs) {
    throw new Error('待加工请添加规格')
  }

  return {
    id: id,
    name: name,
    names: uniqueSpecs(input.names),
    specAxis1: hasSpecs ? String(input.specAxis1 || '').trim() : '',
    specAxis2: hasSpecs ? String(input.specAxis2 || '').trim() : '',
    colors: productKind === 'plain' ? [] : colors,
    sizes: productKind === 'plain' ? [] : sizes,
    productKind: productKind,
    sharedPrice: productKind !== 'plain' && input.sharedPrice !== false,
    createdAt: now,
    updatedAt: now
  }
}

function updateCategory(existing, input, now) {
  if (!existing) {
    throw new Error('种类不存在')
  }
  const next = createCategory({
    name: input.name != null ? input.name : existing.name,
    names: input.names != null ? input.names : existing.names,
    specAxis1: input.specAxis1 != null ? input.specAxis1 : existing.specAxis1,
    specAxis2: input.specAxis2 != null ? input.specAxis2 : existing.specAxis2,
    colors: input.colors != null ? input.colors : existing.colors,
    sizes: input.sizes != null ? input.sizes : existing.sizes,
    productKind: input.productKind != null ? input.productKind : existing.productKind,
    sharedPrice: input.sharedPrice != null ? input.sharedPrice : existing.sharedPrice
  }, now, existing.id)
  next.createdAt = existing.createdAt
  return next
}

function appendCategoryValue(existing, field, value, now) {
  if (!existing) {
    throw new Error('种类不存在')
  }
  const nextValue = String(value || '').trim()
  if (!nextValue) return existing
  const key = field === 'names' || field === 'colors' || field === 'sizes' ? field : ''
  if (!key) return existing
  const list = uniqueSpecs(existing[key]).slice()
  if (list.indexOf(nextValue) >= 0) return existing
  const patch = {}
  patch[key] = list.concat([nextValue])
  return updateCategory(existing, patch, now)
}

function filterCategories(categories, keyword) {
  const query = String(keyword || '').trim().toLowerCase()
  if (!query) {
    return (categories || []).slice()
  }
  return (categories || []).filter(function (item) {
    if (item.name.toLowerCase().indexOf(query) >= 0) return true
    return (item.names || []).some(function (name) {
      return String(name).toLowerCase().indexOf(query) >= 0
    })
  })
}

// 这张单当场结清、因而不进客户欠款的现金。
//   out    = 客户当场付进来的钱
//   return = 店里当场退出去的现金（冲不掉欠款的那部分，见 returnCashRefund）
// 老流水只有 payType 没有 paidAmount，读的时候回推：现结当作全额结清、
// 赊账当作一分没结。不写迁移脚本，理由见 docs/cloud-ledger.md。
// **返回值必须是 round2 的输出**：recordTerms 的整数分等价性依赖这一点。
//
// 库里一共有三代形状，缺字段的回推必须把三代都吃下来：
//   代 A  销售有 payType，退货也有 payType（开退货单时从销售单抄过去的）
//   代 B  销售有 paidAmount，退货**两个字段都没有** —— 那一版把退货冲抵改成了
//         读时现算，退货单头不再存任何结算字段
//   代 C  销售和退货都有 paidAmount（退货的那份由 returnCashRefund 写单头）
//
// 「两个字段都没有」（代 B 的退货）仍然回推成 amount，也就是「整笔退了现金、
// 一分不冲欠款」。这是**刻意的保守值**，不要改成 0，三条独立理由：
//   1. 改成 0 会折出负欠款。现结卖 100 / 退 30 / 无字段 -> receivable = -30，
//      而 assertAccountsValid 是全账户扫描（见下方），一个负账户会让这家店
//      退货 / 改单 / 删单三条写路径一起卡死。
//   2. 出错方向必须可补救。算成「退了现金」，现场若真没退，事后补记一笔收款
//      就对上；算小了要一笔负数收款，系统里没这个操作。见
//      docs/accounting-vs-policy.md 的「退货先冲这张单没收到的钱」。
//   3. 结构上这里算不出正确值。正确值是
//      returnCashRefund(被退销售单, 本次退货额, 其余已退)，需要被退销售单在场；
//      settledAmount 只吃一条记录，不可能给出它。**正确值由
//      repairReturnSplits 在整组退货单上重算给出**（apply.legacyRecordsOf 会跑）。
// 六格分支表钉在 tests/ledger-terms.test.js（M2），反向的负欠款断言在 M2b。
function settledAmount(record) {
  if (!record) return 0
  const amount = toNumber(record.amount)
  if (record.paidAmount == null || record.paidAmount === '') {
    if (record.payType === 'credit') return 0
    if (record.payType === 'cash') return amount
    // 两个字段都没有（代 B 的退货单）：保守回推成整笔现金，理由见上方第 1-3 条。
    // 与 'cash' 同值是**故意**的，不是漏写的分支。
    return amount
  }
  const paid = round2(record.paidAmount)
  if (paid <= 0) return 0
  return paid > amount ? amount : paid
}

// 本单**已结清**额 = 现金结算额 + 预收那一格。
//
// 为什么不把预收并进 settledAmount 而要另开一个函数：那个数被两个语义共用了。
//   - 「本单收了多少**现金**」—— 看板今日实收读它（todayTotals），预收是别的日子
//     收的钱，掺进来今日实收就变成假的（见 docs/accounting-vs-policy.md
//     「看板今日五数」的 G1 对齐条款）。
//   - 「本单**结清**了多少」—— 欠款和退货冲抵读它，抵掉的部分当然不该再算欠款。
// 一个数背两个口径，迟早有一边错，所以拆成两个函数。
//
// **那个取小不是抄顺手，是 D >= 0 的支点。** settledAmount 的取小保证了
// D = amount − settledAmount >= 0，returnCashRefund / recomputeSaleReturns 的
// 份额定义全靠 D >= 0。换成 creditedAmount 之后若不带取小，一条
// paidAmount + prepayUsed > amount 的记录（写路径挡着，但改单、老数据兜底、
// 云函数与小程序版本错位都造得出来）会让 D < 0 —— 代码走 `left <= 0` 分支、
// Σ冲欠款额得 0，而 min(D, Σr) 是负数，**拆分不变量静默失守**：
// assertAccountsValid 只在账户折成负数时才拦得住，单据层的 D < 0 它看不见。
// 守门的是 tests/inventory.test.js 的「取小是 D>=0 的支点」两组（手搭反证 +
// 边界扫描），验收方式：把下面这行取小注释掉，那两组必须**各自独立**变红。
function creditedAmount(record) {
  if (!record) return 0
  const amount = round2(toNumber(record.amount))
  const settled = settledAmount(record)
  // 销售单用 prepayUsed（本单抵掉的预收），退货单用 prepayRefund（回流预收的部分）。
  // 一条记录只可能有其中一格，相加即可，不必按 type 分叉。
  const fromPrepay = round2(toNumber(record.prepayUsed) + toNumber(record.prepayRefund))
  const credited = round2(settled + fromPrepay)
  return credited > amount ? amount : credited
}

// 一张销售单上已经退掉的货值。returnedAmount 是退货时按退货单实际金额累加的
// 持久字段（老流水缺失时回退 returnedQty × 当前单价，老数据读时兜底、不写迁移），
// 不扫退货记录：流水已经在集合里，扫全表要多键索引。
function returnedAmountOfSale(saleRecord) {
  return round2(recordLines(saleRecord).reduce(function (sum, line) {
    const amount = (line.returnedAmount == null || line.returnedAmount === '')
      ? round2(toNumber(line.returnedQty) * toNumber(line.unitPrice))
      : round2(line.returnedAmount)
    return sum + amount
  }, 0))
}

// 本次退货里冲不掉欠款、只能退现金的部分。othersReturned = 这张销售单上
// 「除本次以外」已退的货值。
//
// 为什么把这一刀切在写路径、结果记在退货单头上，而不是像 main 那样在读的时候
// 现算 max(0, 应收−实收−已退)：夹断不可加。聚合的增量维护（applyTermsDelta）
// 要求单条记录的贡献只依赖自己；getSlip 的「当前欠款 − 后缀」要求贡献能按时间
// 拆开。把 max(0,…) 放进折叠里，这两条路都会算错。
// 规则本身仍是 AGENTS.md 那条：退的钱先冲这张单没收到的，冲不掉的才算退现金。
// 冲不掉欠款的那部分怎么分成「退现金」和「回流预收」。单条 append（returnCashRefund）
// 和整组重算（recomputeSaleReturns）必须共用这一份定义，否则两条路会算出两套数。
//
// 顺序是现金优先，但**预收只吸收现金吃不下的那部分，余下仍然回现金**。
// 不能写成「先把 cash 夹到 cashLeft、剩下的全塞给预收」：小数数量下逐张退货
// 取整会让 Σ退货额比单据金额多 1 分（round2(0.5×7.77)×2 = 7.78 > 7.77），
// 那 1 分超出 D + 现金 + 预收 三格之和，会被塞成**凭空的预收**——客户从没预付过，
// 账上却多出 1 分余额。让现金兜底，行为与改动前逐字一致（老账 no-op 的一部分）。
function splitBeyondDebt(beyondDebt, cashLeft, prepayLeft) {
  if (beyondDebt <= 0) return { cash: 0, prepayRefund: 0 }
  const overCash = Math.max(0, round2(beyondDebt - Math.max(0, cashLeft)))
  const prepayRefund = overCash > prepayLeft ? Math.max(0, round2(prepayLeft)) : overCash
  return { cash: round2(beyondDebt - prepayRefund), prepayRefund: prepayRefund }
}

// 返回 { cash, prepayRefund }：冲不掉欠款的那部分再分成「退现金」和「回流预收」。
//
// 顺序是 **欠款 → 现金 → 预收**，不是「欠款 → 预收 → 现金」，理由与上面那条
// 「退货先冲这张单没收到的钱」同源 —— 出错方向必须可补救：
//   - 记成退现金、现场其实没退：补记一笔收款就对上（客户此时无欠款，这笔收款
//     全额转预收，余额刚好补回来）。
//   - 记成回流预收、现场其实退了现金：账上预收多了、抽屉少了，补救需要「把预收
//     换成现金」，系统里没有这个操作，补不回来。
function returnCashRefund(saleRecord, returnAmount, othersReturned) {
  const amount = round2(returnAmount)
  if (!saleRecord) return { cash: amount, prepayRefund: 0 }
  const debt = round2(toNumber(saleRecord.amount) - creditedAmount(saleRecord))
  const left = round2(debt - round2(othersReturned))
  const beyondDebt = left <= 0 ? amount : (left >= amount ? 0 : round2(amount - left))
  if (beyondDebt <= 0) return { cash: 0, prepayRefund: 0 }
  // 本次能退的现金额度 = 当初收进来的现金 − 之前那些退货**已经退掉的现金**。
  // 之前退货冲不掉欠款的总额是 max(0, othersReturned − D)，它们同样先吃现金，
  // 所以已退现金 = min(max(0, O − D), P)。这一步不能省成「额度 = P」：
  // 新退货单永远是这一组的最后一张，它的份额必须等于 recomputeSaleReturns
  // 把整组重算一遍时分给最后一张的那一份，否则单条路径和整组重算会算出两套数。
  const paidCash = settledAmount(saleRecord)
  const othersBeyond = Math.max(0, round2(round2(othersReturned) - debt))
  const cashLeft = Math.max(0, round2(paidCash - Math.min(othersBeyond, paidCash)))
  const prepayLeft = Math.max(0, round2(toNumber(saleRecord.prepayUsed) - Math.max(0, round2(othersBeyond - paidCash))))
  return splitBeyondDebt(beyondDebt, cashLeft, prepayLeft)
}

// ---------------------------------------------------------------------------
// 退货拆分的整体重算
//
// 退货单头的 paidAmount（现金退款额）是**按记账当时的先后顺序**分出来的份额：
//     c_i = clamp(前 i 张退货额之和 − 销售单欠款 D, 0, 本张退货额 r_i)
// 它只有作为一组才有意义。这一组的唯一正确性判据是：
//     Σ(r_i − c_i) == min(D, Σr_i)                      —— 【拆分不变量】
//
// 加一张新退货单永远维持它（新的那张就是最后一张）。破坏它的是另外三条写入：
// 改销售单的欠款基准 D（改金额 / 实收 / 单价 / 客户）、改任一张退货单（前缀和变了）、
// 删任一张退货单（前缀和变了）。对策不是拦（老实现用 assertSaleEditKeepsReturnSplit /
// assertReturnSplitFresh 两个守卫一刀切，店主要先删掉后面的退货单才能改），而是把
// 该销售单名下的**全部退货单**加载进同一笔写入（recordsNeeded 的 saleReturns，
// 见 utils/ledger-apply.js），在这里按记账顺序整体重算一遍。守卫拿掉的前提就是
// 这份重算补上了：任何一条牵动拆分的写入，落库时其余份额一并被拨对。
// 守门员是 tests/inventory.test.js 末尾的拆分不变量 fuzzer。
// ---------------------------------------------------------------------------

// 把一张销售单名下的全部退货单按记账顺序整体重算 paidAmount。触发：改销售单
// （欠款基准 D 变了）、改/删任何一张退货单（前缀和变了）。份额定义和 returnCashRefund
// 同一条规则：先冲这张单没收到的钱，冲不掉的才算退现金。
// 记账顺序 = (createdAt 升序, id 升序) = sortKey 升序：sortKey = pad13(createdAt)_id，
// 前缀相同后比较的子串与 id 字符串比较逐条等价（ledger-apply.js 的 makeSortKey）。
// 同时把退货单头过期的客户字段拨到销售单当前值 —— id / 姓名 / 电话 / 地址四个
// 都继承自被退销售单（applyReturnOrder），不是各自录入的：不拨 customerId 会把
// 这个客户的退货挂在旧客户账上，只拨 customerId 又会让这条记录自相矛盾（挂在新
// 客户账下，却印着旧客户的名字和地址）。所以要拨就整组拨。
// 返回 { records, changes }：records 是替换后的新数组；changes = [{before, after}]
// 只含有实际变化的退货单，供多条 delta 的欠款校验和上层 diff 用。
function recomputeSaleReturns(records, saleRecord) {
  const saleId = String((saleRecord && saleRecord.id) || '')
  if (!saleRecord || !saleId) {
    return { records: records, changes: [] }
  }
  const debt = round2(toNumber(saleRecord.amount) - creditedAmount(saleRecord))
  const siblings = (records || []).filter(function (item) {
    return item && item.type === 'return'
      && String((recordLines(item)[0] || {}).saleOrderId || '') === saleId
  }).slice().sort(function (a, b) {
    const ta = toNumber(a.createdAt)
    const tb = toNumber(b.createdAt)
    if (ta !== tb) return ta < tb ? -1 : 1
    const ia = String(a.id || '')
    const ib = String(b.id || '')
    if (ia === ib) return 0
    return ia < ib ? -1 : 1
  })
  const changes = []
  let left = debt
  // 三格 running 计数器，按 欠款 → 现金 → 预收 的顺序吃掉每张退货单的金额。
  // 分配规则见 splitBeyondDebt —— 现金兜底，零头不会变成凭空的预收。
  let cashLeft = settledAmount(saleRecord)
  let prepayLeft = round2(toNumber(saleRecord.prepayUsed))
  const rewritten = siblings.map(function (ret) {
    const amount = round2(toNumber(ret.amount))
    const beyondDebt = left <= 0 ? amount : (left >= amount ? 0 : round2(amount - left))
    left = round2(Math.max(0, round2(left - amount)))
    const share = splitBeyondDebt(beyondDebt, cashLeft, prepayLeft)
    const cash = share.cash
    const prepayRefund = share.prepayRefund
    cashLeft = round2(Math.max(0, round2(cashLeft - cash)))
    prepayLeft = round2(Math.max(0, round2(prepayLeft - prepayRefund)))
    const want = {
      customerId: saleRecord.customerId || '',
      customerName: saleRecord.customerName || '',
      customerPhone: saleRecord.customerPhone || '',
      customerAddress: saleRecord.customerAddress || ''
    }
    // 「还没 materialize」的判据和 settledAmount 保持同一条：null 和 '' 都算缺。
    // 这类老退货单即使份额算出来相等也要重写（paidAmount = cash 并 delete
    // payType）——否则下游 settledAmount 会按老 payType 把它回推成整笔退现金 /
    // 整笔冲欠款，账就飞了。两处判据必须一致，否则空串会被当成已 materialize
    // 跳过重写，读的时候却仍按 payType 回推。
    // prepayRefund 缺省即 0，所以老退货单（一格都没有）比对时 0 === 0 自然相等，
    // 不会被这一条平白拖成「有变化」。
    const materialized = !(ret.paidAmount == null || ret.paidAmount === '')
    if (materialized && round2(ret.paidAmount) === cash
      && round2(toNumber(ret.prepayRefund)) === prepayRefund
      && ret.customerId === want.customerId
      && ret.customerName === want.customerName
      && ret.customerPhone === want.customerPhone
      && ret.customerAddress === want.customerAddress) {
      return ret
    }
    const nextRet = Object.assign({}, ret, want, { paidAmount: cash })
    // 没有预收回流就不要往单头塞一个 0：老退货单的形状保持原样，
    // record-shape 的往返断言和 diffRecords 都不会因为多一个恒零字段而变脏。
    if (prepayRefund > 0) {
      nextRet.prepayRefund = prepayRefund
    } else {
      delete nextRet.prepayRefund
    }
    delete nextRet.payType
    changes.push({ before: ret, after: nextRet })
    return nextRet
  })
  if (!changes.length) {
    return { records: records, changes: [] }
  }
  const byId = {}
  rewritten.forEach(function (item) {
    byId[item.id] = item
  })
  return {
    records: (records || []).map(function (item) {
      const id = item && item.id
      return byId[id] || item
    }),
    changes: changes
  }
}

// 把同单退货行的单价拨到销售行的新单价。
//
// 退货行的 unitPrice 从来不是用户录的：pages/sale-return 只收数量，价格是
// applyReturnOrder 从被退销售行复制过去的**派生值**。销售行改了价、退货行不跟，
// 同一张单里同一件商品就有了两套价 —— 销售额 = 新价销售额 − 旧价退货额，毛利和
// 欠款同理，误差 = 已退件数 ×（旧单价 − 新单价），没有上界；改成 0 元赠品还能把
// 销售额和客户「累计销售」算成负数。returnedAmount 让「Σ退货额」这条**内部**
// 一致性成立，但内部自洽不等于对外正确，两套价是另一件事。
//
// 口径等于店主手工的「先删退货 → 改价 → 重录退货」，这里把它做成一步：那条路
// 重录出来的退货行本来就会从改完价的销售行再复制一次单价。
//
// 只拨 unitPrice，**不碰 costPrice**：退货行的 costPrice 是 restockLine 当时把成本
// 放回哪一格的依据，事后改它而不重跑一遍入库，库存成本就和流水对不上了。
//
// saleLines = 已经改好的销售行（updateRecord 里的 nextLines）。
// 返回 { records, lines, changes }：lines 是回填了新 returnedAmount 的销售行，
// changes = [{before, after}] 只含真的变了的退货单，供 assertAccountsAfterAll 的
// 欠款校验和 ledger-apply 的写入 diff 用。
//
// **returnedAmount 由构造直接取 Σ退货额，不再依赖改价前的原值。**
// 老写法是「原值 + 拨价差额」，它有一个前提：原值本身就是真值。而缺 returnedAmount
// 的老流水恰恰不满足这个前提 —— 那时读的一端按 returnedQty × **销售行当前单价**
// 回推，只有「这行的每一张退货都按销售行当时的价开」才等于真值。同一条销售行
// 既缺 returnedAmount、退货行又挂着另一套价（预检 P8 × P14 的交集）时回推值就是
// 错的，而「原值 + 差额」会把这个错值一路加下去、固化进记录。所以这里改成遍历时
// 直接把每张退货行的**最终** amount 累进 totalOf，最后整个覆盖 —— 拨过价的和
// 没拨价的都要累计，否则总额就少了没拨那几张。
//
// 于是「有匹配退货行、但价格已经一致」也不能早退：那一趟正好把缺失的
// returnedAmount materialize 成真值（Σ退货额），是这条路上唯一一次免费的修复。
// 早退只发生在**一条匹配的退货行都没有**时（孤儿、或退货单没被加载进来）——
// 那时 Σ 无从算起，returnedAmount 保持原样，**不要写 0**。
function repriceSaleReturns(records, saleId, saleLines) {
  const orderId = String(saleId || '')
  const changes = []
  if (!orderId) {
    return { records: records, lines: saleLines, changes: changes }
  }
  const priceOf = Object.create(null)
  ;(saleLines || []).forEach(function (line) {
    const lineId = String(line.lineId || '')
    if (lineId) priceOf[lineId] = round2(toNumber(line.unitPrice))
  })
  const totalOf = Object.create(null)
  const rewritten = (records || []).map(function (item) {
    if (!item || item.type !== 'return') return item
    if (String((recordLines(item)[0] || {}).saleOrderId || '') !== orderId) return item
    let touched = false
    const lines = recordLines(item).map(function (line) {
      const lineId = String(line.saleLineId || '')
      if (!Object.prototype.hasOwnProperty.call(priceOf, lineId)) return line
      const unitPrice = priceOf[lineId]
      // 累计必须在分支**外**：没拨价的那几张也是 Σ退货额的一部分
      if (round2(toNumber(line.unitPrice)) === unitPrice) {
        totalOf[lineId] = round2(toNumber(totalOf[lineId]) + round2(toNumber(line.amount)))
        return line
      }
      touched = true
      const qty = round2(toNumber(line.qty))
      const amount = round2(qty * unitPrice)
      totalOf[lineId] = round2(toNumber(totalOf[lineId]) + amount)
      return Object.assign({}, line, {
        unitPrice: unitPrice,
        amount: amount,
        profit: round2((unitPrice - toNumber(line.costPrice)) * qty * -1)
      })
    })
    if (!touched) return item
    const after = Object.assign({}, item, {
      lines: lines,
      amount: sumBy(lines, 'amount'),
      profit: sumBy(lines, 'profit')
    })
    changes.push({ before: item, after: after })
    return after
  })
  const hit = Object.keys(totalOf)
  if (!hit.length) {
    return { records: records, lines: saleLines, changes: changes }
  }
  return {
    // 一条都没拨价时 rewritten 逐项引用相等，返回入参本身省掉一次分配
    records: changes.length ? rewritten : records,
    lines: (saleLines || []).map(function (line) {
      const lineId = String(line.lineId || '')
      if (!Object.prototype.hasOwnProperty.call(totalOf, lineId)) return line
      if (round2(toNumber(line.returnedAmount)) === totalOf[lineId]
        && line.returnedAmount != null && line.returnedAmount !== '') {
        return line
      }
      return Object.assign({}, line, { returnedAmount: totalOf[lineId] })
    }),
    changes: changes
  }
}

// 一整份流水上的退货份额整体重算：把 recomputeSaleReturns 按销售单铺开跑一遍。
//
// 为什么需要它：单张退货单的 paidAmount 只有作为一组才有意义（见上方【拆分不变量】），
// 而库里存着三代形状（见 settledAmount 的注释）。代 B 的退货单两个结算字段都没有，
// 读时被 settledAmount 保守回推成「整笔退现金」——一分都不冲欠款，欠款算大（B1）；
// 改过销售单客户之后，退货单头留着旧 customerId，一个客户少算、另一个多算（B2）。
// 这两类都不是单条记录能修的，必须把同一张销售单名下的退货单**整组**拿到一起，
// 按记账顺序重新分份额、并把客户四字段拨到销售单当前值。
//
// 为什么不塞进 migrateRecordShape：**那一层受 needsRecordMigration 门控**，只在
// 「还是按行的老形状」时才跑。代 B / 代 C 的账本已经是 lines 形状，塞进去会让它们
// 整批跳过修复——而代 B 恰恰是 B1 的来源。挂载点必须是无条件跑的 legacyRecordsOf
// （见 utils/ledger-apply.js）。
// 顺带一提口径也不同：那一层是「换字段不许换钱」，这一层就是来改钱的。但**不要**
// 拿「否则 tests/ledger-terms.test.js 那条常驻断言会变红」当理由——实测不会红，
// 那条语料的退货是一致的代 A，重算恰好是恒等。门控才是真理由。
//
// 复杂度必须是 O(n)：它在读路径上，未迁移的账本每次读都要跑一遍。所以先一趟
// 建索引分组，每组只在自己那几条上调一次 recomputeSaleReturns，**不要**写成
// 「对每张销售单在全量数组上 filter」的 O(n·m)。
//
// 幂等：代 C（已 materialize 且客户字段已对齐）零改动，此时返回**入参本身**，
// 引用相等、零分配。
//
// 孤儿退货（lines[0].saleOrderId 为空，或被退销售单不在这份数组里）份额无从算起，
// 原样保留 settledAmount 的回推值。**注意这个回推值只对代 B 孤儿是保守的**：
// 代 A 孤儿（payType:'credit'）和代 C 孤儿（paidAmount < amount）仍然会折出负账户
// ——销售 cash 100 + 同客户孤儿退货 credit 30 → receivable = -30。这不是本次引入的
// （基线同样如此），但下一趟写迁移校验（V6 负账户 / V11 孤儿清单）的人别假设
// 「孤儿一定非负」。
function repairReturnSplits(records) {
  const list = records || []
  const salesById = Object.create(null)
  const groups = Object.create(null)
  const saleIds = []
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    if (!item) continue
    if (item.type === 'out') {
      const saleId = String(item.id || '')
      if (saleId) salesById[saleId] = item
      continue
    }
    if (item.type !== 'return') continue
    const saleId = String((recordLines(item)[0] || {}).saleOrderId || '')
    if (!saleId) continue
    if (!groups[saleId]) {
      groups[saleId] = []
      saleIds.push(saleId)
    }
    groups[saleId].push(item)
  }
  let replaced = null
  for (let i = 0; i < saleIds.length; i++) {
    const saleId = saleIds[i]
    const sale = salesById[saleId]
    if (!sale) continue
    const result = recomputeSaleReturns(groups[saleId], sale)
    if (!result.changes.length) continue
    if (!replaced) replaced = Object.create(null)
    result.changes.forEach(function (change) {
      const id = String((change.after && change.after.id) || '')
      if (id) replaced[id] = change.after
    })
  }
  if (!replaced) return records
  return list.map(function (item) {
    const id = item && item.id
    return (id && replaced[id]) || item
  })
}

// 退货单指向的销售单。一次退货只能退同一张销售单，所以看第一行就够；找不到
// （老退货行没有 saleOrderId，或指向的不是销售单）就返回 null、不触发整体重算，
// 和 updateRecord 里对老退货行的既有容忍口径一致：updateRecord 那条路后面
// findSaleLine 会抛「销售流水不存在」拦住（同样只认 type === 'out'，见
// findSaleLine），deleteRecord 那条路本来就该让坏数据删得掉。
function saleOrderOfReturn(records, returnRecord) {
  const saleId = String((recordLines(returnRecord)[0] || {}).saleOrderId || '')
  if (!saleId) return null
  return (records || []).find(function (item) {
    return item.id === saleId && item.type === 'out'
  }) || null
}

function isOpening(record) {
  return record && record.type === 'opening'
}

function isAdjust(record) {
  return record && (record.type === 'adjust_in' || record.type === 'adjust_out')
}

function isInboundStock(record) {
  return record && (record.type === 'in' || record.type === 'adjust_in')
}

function adjustReasons(type) {
  if (type === 'adjust_in') {
    return [
      { value: 'surplus', label: '盘盈' },
      { value: 'gift', label: '赠品' },
      { value: 'other', label: '其他' }
    ]
  }
  if (type === 'adjust_out') {
    return [
      { value: 'damage', label: '报损' },
      { value: 'shortage', label: '盘亏' },
      { value: 'gift', label: '赠品' },
      { value: 'other', label: '其他' }
    ]
  }
  return []
}

function adjustReasonAllowed(type, reason) {
  return adjustReasons(type).some(function (item) {
    return item.value === reason
  })
}

function adjustTypeText(record) {
  if (!record) return '调整'
  const reason = record.reason != null ? record.reason : firstLine(record).reason
  if (record.type === 'adjust_in') {
    if (reason === 'surplus') return '盘盈'
    if (reason === 'gift') return '赠品入库'
    if (reason === 'other') return '其他入库'
    return '调整入库'
  }
  if (record.type === 'adjust_out') {
    if (reason === 'damage') return '报损'
    if (reason === 'shortage') return '盘亏'
    if (reason === 'gift') return '赠品出库'
    if (reason === 'other') return '其他出库'
    return '调整出库'
  }
  return '调整'
}

function isCustomerAccountRecord(record) {
  return record && (
    record.type === 'out'
    || record.type === 'pay'
    || record.type === 'return'
    || record.type === 'opening'
  )
}

// 聚合累加器用整数分存：增量维护要反复加减，浮点会漂，整数在 2^53 内精确
// （约 9 万亿元）。
//
// 等价性的前提（不是"fuzz 试过很多次没炸"，是可证的）：所有记录的 amount /
// profit 都是 round2() 或 sumBy() 的输出，而 cents(round2(n/100)) 对整数 n
// 恒等，所以「先转分再累加」与「先累加再 round2」在这类输入上必然同解。
//
// 前提一旦被破坏就会静默算错账：金额若带第三位小数，误差 =
// Σ(逐条舍入误差) − 整体舍入误差，随记录条数线性增长、无上界、方向不固定。
// **新增写入路径不得绕过 round2 往记录上写 amount / profit。**
// 反例已钉在 tests/ledger-terms.test.js 的「边界情况 (c)」。
function cents(value) {
  return Math.round(toNumber(value) * 100)
}

function yuan(c) {
  return round2(c / 100)
}

function emptyTerms() {
  return {
    saleCount: 0,
    salesSum: 0,
    returnsSum: 0,
    creditSalesSum: 0,
    creditReturnsSum: 0,
    openingsSum: 0,
    paidSum: 0,
    prepaySum: 0,
    prepayUsedSum: 0,
    purchaseSum: 0,
    profitSum: 0,
    count: 0
  }
}

// 单条流水对聚合的贡献，单位「分」。
// 全量重算和增量维护共用这一份定义 —— 两者不可能算出不同的数。
function recordTerms(record) {
  const amount = cents(record && record.amount)
  const profit = cents(record && record.profit)
  const type = record && record.type
  return {
    saleCount: type === 'out' ? 1 : 0,
    salesSum: type === 'out' ? amount : 0,
    returnsSum: type === 'return' ? amount : 0,
    creditSalesSum: type === 'out' ? amount - cents(creditedAmount(record)) : 0,
    creditReturnsSum: type === 'return' ? amount - cents(creditedAmount(record)) : 0,
    openingsSum: isOpening(record) ? amount : 0,
    // 收款单的 amount 是收到的总额；超出当时欠款的那部分记在 prepayAdded 上，
    // 不冲欠款，所以要先减掉再进 paidSum。
    paidSum: type === 'pay' ? amount - cents(record && record.prepayAdded) : 0,
    // 预收余额也是两个线性折叠项，和 receivable 同构：发生 − 使用。
    // 退货的 prepayRefund 是「把抵掉的预收还回去」，所以进的是使用那一侧的负数。
    prepaySum: (type === 'out' || type === 'pay') ? cents(record && record.prepayAdded) : 0,
    prepayUsedSum: type === 'out'
      ? cents(record && record.prepayUsed)
      : (type === 'return' ? -cents(record && record.prepayRefund) : 0),
    purchaseSum: type === 'in' ? amount : 0,
    profitSum: (type === 'out' || type === 'return') ? profit : 0,
    count: 1
  }
}

function termsCustomerId(record) {
  return (isCustomerAccountRecord(record) && record.customerId) || ''
}

// sign = +1 记入，-1 冲销。返回新对象，不改动入参。
function addTerms(target, terms, sign) {
  const t = target || emptyTerms()
  const s = sign < 0 ? -1 : 1
  return {
    saleCount: t.saleCount + s * terms.saleCount,
    salesSum: t.salesSum + s * terms.salesSum,
    returnsSum: t.returnsSum + s * terms.returnsSum,
    creditSalesSum: t.creditSalesSum + s * terms.creditSalesSum,
    creditReturnsSum: t.creditReturnsSum + s * terms.creditReturnsSum,
    openingsSum: t.openingsSum + s * terms.openingsSum,
    paidSum: t.paidSum + s * terms.paidSum,
    prepaySum: t.prepaySum + s * terms.prepaySum,
    prepayUsedSum: t.prepayUsedSum + s * terms.prepayUsedSum,
    purchaseSum: t.purchaseSum + s * terms.purchaseSum,
    profitSum: t.profitSum + s * terms.profitSum,
    count: t.count + s * terms.count
  }
}

// terms -> 单个客户账户的对外形状（元）。summarizeAllCustomerAccounts /
// summarizeCustomerAccount 的字段完全靠这份投影定义，两者不能各算一套。
function accountOf(terms) {
  const t = terms || emptyTerms()
  const creditAmount = t.creditSalesSum + t.openingsSum - t.creditReturnsSum
  return {
    count: t.saleCount,
    amount: yuan(t.salesSum - t.returnsSum),
    creditAmount: yuan(creditAmount),
    paidAmount: yuan(t.paidSum),
    receivable: yuan(creditAmount - t.paidSum),
    // 预收余额。与 receivable 平行、各自 >= 0、**互不相消** —— 客户可以同时
    // 欠 84 又存着 200 预收，设计稿的并存态要的就是这个（净成一个数就丢信息了）。
    prepay: yuan(t.prepaySum - t.prepayUsedSum)
  }
}

// terms -> 全店汇总的对外形状（元）。computeTotals / summarizeRecords 共用。
function totalsOf(terms) {
  const t = terms || emptyTerms()
  return {
    salesAmount: yuan(t.salesSum - t.returnsSum),
    purchaseAmount: yuan(t.purchaseSum),
    profit: yuan(t.profitSum),
    receivable: yuan(t.creditSalesSum + t.openingsSum - t.creditReturnsSum - t.paidSum),
    count: t.count
  }
}

// terms -> **一个时间段**的对外形状（元）。就是 totalsOf 去掉 receivable 一项，
// 由它派生而不是另写一遍，两者不可能算出不同的销售额 / 进货额 / 毛利。
//
// **为什么砍掉 receivable**：欠款是**存量**，不是流量。把 totalsOf 的公式套在
// 一段流水上，算出来的是「这段时间里欠款净增了多少」——一个和「欠款」长得一模
// 一样、含义完全不同的数。同屏还挂着一个真的欠款总额（accounts / aggregate 的
// 投影，见 docs/cloud-ledger.md「聚合值」），两个数并排放，认错是迟早的事。
// 设计稿也是这么定的：流水页的本月摘要条只有进货 / 销售 / 毛利三列，欠款是存量、
// 不在这一屏重复。真要「本期净增欠款」，那就得叫 receivableDelta，另开一个字段
// 名，不许复用 receivable 这个名字。
//
// **笔数只有 count（这一段里的流水条数）**，没有「销售 N 笔 / 进货 N 笔」：
// terms 里只有 saleCount，进货压根没有计数字段。要分型笔数得给 terms 加字段，
// 而 terms 是增量累加器 applyTermsDelta 维护的，加字段要连存量账本一起回填 ——
// 那是另一件事，不在这里顺手做。
//
// **和 todayTotals 的六项不是一套，别拿字段数对照。** todayTotals 是「今日」这
// 一个固定窗口上的**单据口径**实现（销售额 / 实收 / 未收 / 毛利 / 进货额 / 进货
// 笔数），这里是任意窗口上的 terms 折叠。三项重合的必须逐分相等（T-A9 ⑤ 钉着：
// salesAmount / profit，以及 inAmount ↔ purchaseAmount）。
//
// **今日五数里的「实收 / 未收」没有搬过来，但不是搬不了 —— 它们是流量，有窗口
// 形式，而且从 terms 一行就能推出来**（写在这里省得下一个人再推一遍）：
//     本期销售单实收 = salesSum - creditSalesSum - returnsSum + creditReturnsSum
//     本期销售单未收 = creditSalesSum - creditReturnsSum
// 没加是因为设计稿的摘要条只有进货 / 销售 / 毛利三列，没有调用点；每多一个金额
// 字段就多一处口径要对齐。真要加就照上面两行推，**不要再写一遍 todayTotals 那套
// 逐类型累加**，那会变成同一个量的第二份实现。
//
// **注意「本期销售单未收」和「欠款总额」是两个量，不要因为都叫「未收 / 欠款」就
// 混起来**：前者只吃本窗口的销售单和退货单，是流量；后者
// （totalsOf.receivable = creditSalesSum + openingsSum - creditReturnsSum - paidSum）
// 还吃期初和收款、并且是从开店累计到现在的**存量**，没有窗口形式。这正是上面
// 「窗口汇总不回 receivable」那条的精确版本。
function windowTotalsOf(terms) {
  const all = totalsOf(terms)
  return {
    salesAmount: all.salesAmount,
    purchaseAmount: all.purchaseAmount,
    profit: all.profit,
    count: all.count
  }
}

// -> { [customerId]: terms }，跳过 customerId 为空或非客户账记录的流水
function foldAccountTerms(records) {
  const stats = Object.create(null)
  ;(records || []).forEach(function (record) {
    const customerId = termsCustomerId(record)
    if (!customerId) return
    stats[customerId] = addTerms(stats[customerId], recordTerms(record), 1)
  })
  const result = {}
  Object.keys(stats).forEach(function (customerId) {
    result[customerId] = stats[customerId]
  })
  return result
}

// -> terms，全量流水折叠成一份全店汇总
function foldTotalTerms(records) {
  let terms = emptyTerms()
  ;(records || []).forEach(function (record) {
    terms = addTerms(terms, recordTerms(record), 1)
  })
  return terms
}

// 唯一的聚合改动入口。before / after 至少一个非空：
// before 为空 = 新增；after 为空 = 删除；都非空 = 就地改（含换客户）。
// state = { accounts: {cid: terms}, aggregate: terms }
// 某客户的 terms 冲销到 count === 0 时删掉该 key，
// 以保持与 foldAccountTerms（只给有流水的客户建条目）逐字段一致。
function applyTermsDelta(state, before, after) {
  const accounts = Object.assign({}, state && state.accounts)
  let aggregate = (state && state.aggregate) || emptyTerms()

  function bump(record, sign) {
    if (!record) return
    const terms = recordTerms(record)
    aggregate = addTerms(aggregate, terms, sign)
    const customerId = termsCustomerId(record)
    if (!customerId) return
    const next = addTerms(accounts[customerId], terms, sign)
    if (next.count === 0) {
      delete accounts[customerId]
    } else {
      accounts[customerId] = next
    }
  }

  bump(before, -1)
  bump(after, 1)

  return { accounts: accounts, aggregate: aggregate }
}

// 一段流水对某客户欠款的净贡献，口径与 summarizeCustomerAccount 完全一致。单位「元」。
// 送货单欠款用它从「当前欠款」倒推「截断到某时刻的欠款」，见 receivableAt。
function receivableDelta(records, customerId) {
  if (!customerId) return 0
  let terms = emptyTerms()
  ;(records || []).forEach(function (record) {
    if (termsCustomerId(record) !== customerId) return
    terms = addTerms(terms, recordTerms(record), 1)
  })
  return accountOf(terms).receivable
}

function summarizeCustomerAccount(records, customerId) {
  const related = records.filter(function (item) {
    return item.customerId === customerId && isCustomerAccountRecord(item)
  })
  const sales = related.filter(function (item) {
    return item.type === 'out'
  })
  let terms = emptyTerms()
  related.forEach(function (item) {
    terms = addTerms(terms, recordTerms(item), 1)
  })
  const account = accountOf(terms)
  return {
    count: account.count,
    amount: account.amount,
    creditAmount: account.creditAmount,
    paidAmount: account.paidAmount,
    receivable: account.receivable,
    prepay: account.prepay,
    records: sales,
    ledger: related
  }
}

function summarizeAllCustomerAccounts(records) {
  const terms = foldAccountTerms(records)
  const result = {}
  Object.keys(terms).forEach(function (customerId) {
    result[customerId] = accountOf(terms[customerId])
  })
  return result
}

function getTotalReceivable(records) {
  return totalsOf(foldTotalTerms(records)).receivable
}

// ctx（可选）= { accounts: {customerId: terms} }。给了就用账本里的累加器算欠款上限，
// records 只当「调用方已加载的相关流水」用（这个动作一条都不需要，生产路径传 []）。
// 不给就退回老口径：从整份 records 现算。两条路口径完全一致，见 accountOf。
function receivableOf(ctx, records, customerId) {
  if (ctx && ctx.accounts) {
    return accountOf(ctx.accounts[customerId]).receivable
  }
  return summarizeCustomerAccount(records, customerId).receivable
}

// 收款不能超过欠款这条线，改完之后要重新检查一遍。
// 有 ctx 就按「老聚合 ± 本条记录的贡献」查，没有就按老口径全量重折叠。
function assertAccountsValid(accounts) {
  Object.keys(accounts || {}).forEach(function (customerId) {
    const account = accountOf(accounts[customerId])
    if (account.receivable < 0) {
      throw new Error('改完后收款会超过赊账，请先改收款记录')
    }
    // 预收余额和欠款一样不能是负的：抵扣不能超过客户存过的钱。
    // 和 receivable 那条一样是**全账户扫描**，不是按单校验 —— 抵扣额度依赖
    // 「此刻这个客户的余额」，那是所有流水折出来的，单条记录自己看不见。
    if (account.prepay < 0) {
      throw new Error('改完后预收抵扣会超过客户预收余额，请先改抵扣或收款记录')
    }
  })
}

// deltas = [{before, after}]，按序套 applyTermsDelta 后整体校验；末态与顺序无关。
// 多条 delta 是整体重算的配套：改销售单 / 改删退货单时，同单其余退货单的份额
// 变化也要一并计入欠款校验。
function assertAccountsAfterAll(ctx, records, deltas) {
  if (ctx && ctx.accounts) {
    let accounts = ctx.accounts
    ;(deltas || []).forEach(function (item) {
      accounts = applyTermsDelta({ accounts: accounts }, item.before, item.after).accounts
    })
    assertAccountsValid(accounts)
    return
  }
  assertReceivableValid(records)
}

function assertAccountsAfter(ctx, records, before, after) {
  assertAccountsAfterAll(ctx, records, [{ before: before, after: after }])
}

function applyPayment(records, payload, now, id, ctx) {
  const customerId = String(payload.customerId || '')
  if (!customerId) {
    throw new Error('请选择客户')
  }
  const amount = round2(payload.amount)
  if (amount <= 0) {
    throw new Error('收款金额必须大于 0')
  }
  // 「收款不能超过当前欠款」这条闸门放开了：多收的部分记预收，不再是错误。
  // 拆分在**写路径**定死（prepayAdded 写进单头），不在读的时候按金额反推 ——
  // 反推要靠「当时的欠款」，那是所有更早流水折出来的，读的时候已经不在场了。
  const receivable = receivableOf(ctx, records, customerId)
  const prepayAdded = amount > receivable ? round2(amount - Math.max(0, receivable)) : 0

  const record = {
    id: id,
    type: 'pay',
    amount: amount,
    profit: 0,
    remark: String(payload.remark || '').trim(),
    customerId: customerId,
    customerName: String(payload.customerName || '').trim(),
    customerPhone: String(payload.customerPhone || '').trim(),
    customerAddress: String(payload.customerAddress || '').trim(),
    createdAt: now,
    lines: []
  }
  if (prepayAdded > 0) record.prepayAdded = prepayAdded

  return {
    records: [record].concat(records),
    record: record
  }
}

function applyOpening(records, payload, now, id) {
  const customerId = String(payload.customerId || '')
  if (!customerId) {
    throw new Error('请选择客户')
  }
  const amount = round2(payload.amount)
  if (amount <= 0) {
    throw new Error('期初欠款必须大于 0')
  }

  const record = {
    id: id,
    type: 'opening',
    amount: amount,
    profit: 0,
    remark: String(payload.remark || '').trim(),
    customerId: customerId,
    customerName: String(payload.customerName || '').trim(),
    customerPhone: String(payload.customerPhone || '').trim(),
    customerAddress: String(payload.customerAddress || '').trim(),
    createdAt: now,
    lines: []
  }

  return {
    records: [record].concat(records),
    record: record
  }
}

// 本单实收。新写法直接给 paidAmount；没给就按老的 payType 回推，让还没更新的
// 小程序也能继续开单（云函数和小程序不是同一次部署）。两个都没有时按收满算，
// 和以前默认现结一致。fallback 用于改流水：不动实收时保留原值，并跟着新应收收口。
// 返回 { paidAmount, prepayUsed, prepayAdded } 三格。
//
// 「实收不能超过应收」这条闸门放开了 —— 多收的钱不再是错误，是**预收**。但夹断
// 本身没有放开：单头的 paidAmount 仍然夹在 (应收 − 抵扣) 以内，溢出的部分改记
// 到 prepayAdded 上，进客户的预收余额。所以 creditedAmount <= amount 恒成立，
// 老账的欠款一分不变（见 tests/inventory.test.js 的 no-op 一节）。
function resolvePaidAmount(payload, amount, fallback, fallbackPrepayUsed) {
  const due = round2(amount)
  // 抵扣和实收同一条 fallback 规矩：改流水时没传就保留原值。不给 fallback
  // 的话，任何一次「只改备注」的保存都会把抵扣悄悄抹成 0，客户的预收余额凭空长回来。
  const prepayUsed = (payload && payload.prepayUsed != null && payload.prepayUsed !== '')
    ? round2(payload.prepayUsed)
    : round2(toNumber(fallbackPrepayUsed))
  if (prepayUsed < 0) {
    throw new Error('预收抵扣不能为负数')
  }
  if (prepayUsed > due) {
    // 只有显式传进来的抵扣才报错；从原记录继承来的抵扣遇上「金额改小了」要
    // 自动收口，否则店主改个单价就被自己上一单的抵扣卡死，还无从下手。
    if (payload && payload.prepayUsed != null && payload.prepayUsed !== '') {
      throw new Error('预收抵扣不能超过应收 ' + due)
    }
  }
  const usedCapped = prepayUsed > due ? due : prepayUsed
  // 抵扣之后还要收的现金上限。抵满了就是 0，收满 chip 上那个数就是它。
  const cashDue = round2(due - usedCapped)
  if (payload && payload.paidAmount != null && payload.paidAmount !== '') {
    const paid = round2(payload.paidAmount)
    if (paid < 0) {
      throw new Error('实收不能为负数')
    }
    // 一张单不要既抵预收又转预收：那是把钱从左口袋掏到右口袋再掏回来，
    // 现场不会这么开单，允许它只会让对账时多一种看不懂的形状。
    if (usedCapped > 0 && paid > cashDue) {
      throw new Error('已抵扣预收，实收不能超过 ' + cashDue)
    }
    return {
      paidAmount: paid > cashDue ? cashDue : paid,
      prepayUsed: usedCapped,
      prepayAdded: paid > cashDue ? round2(paid - cashDue) : 0
    }
  }
  let kept
  if (payload && payload.payType === 'credit') kept = 0
  else if (payload && payload.payType === 'cash') kept = cashDue
  else if (fallback == null) kept = cashDue
  else {
    kept = round2(fallback)
    if (kept < 0) kept = 0
  }
  return {
    paidAmount: kept > cashDue ? cashDue : kept,
    prepayUsed: usedCapped,
    prepayAdded: 0
  }
}

// 把三格写进单头。为 0 的格子**不写**：老单的形状原样不动，
// record-shape 的往返断言和 diffRecords 不会因为多几个恒零字段而变脏。
function applyPrepayFields(record, settlement) {
  record.paidAmount = settlement.paidAmount
  if (settlement.prepayUsed > 0) record.prepayUsed = settlement.prepayUsed
  else delete record.prepayUsed
  if (settlement.prepayAdded > 0) record.prepayAdded = settlement.prepayAdded
  else delete record.prepayAdded
  return record
}

// 判据是「已结清额」不是「现金实收」：抵了预收就等于结清了，散客那条线不该
// 因为客户掏的是余额而不是现钞就把单拦下来。（不过散客本来也不可能有预收余额，
// 预收挂在客户身上；这里按 credited 判是为了口径统一，不是为了放行某种单。）
function assertCustomerForDebt(settlement, amount, customerId) {
  const credited = round2(round2(settlement.paidAmount) + round2(settlement.prepayUsed))
  if (credited < round2(amount) && !customerId) {
    throw new Error('实收少于应收，欠款必须记在客户名下，请先选择客户')
  }
}

function applySaleOrder(products, records, payload, now, orderId, nextId, skus, ctx) {
  const items = payload.items || []
  if (!items.length) {
    throw new Error('请先加入商品')
  }

  // 先把每行金额算出来，整单应收才有得比；顺带把数量和售价挡在实收校验前面，
  // 免得填错数量时先报「实收超过应收」这种看不懂的错。
  const lineAmounts = items.map(function (item) {
    const qty = round2(item.qty)
    const unitPrice = round2(item.unitPrice)
    if (qty <= 0) {
      throw new Error('销售数量必须大于 0')
    }
    if (unitPrice < 0) {
      throw new Error('售价不能为负数')
    }
    return round2(qty * unitPrice)
  })
  const amount = round2(lineAmounts.reduce(function (sum, value) {
    return sum + value
  }, 0))
  const settlement = resolvePaidAmount(payload, amount)
  const customerId = String(payload.customerId || '')
  assertCustomerForDebt(settlement, amount, customerId)
  if ((settlement.prepayUsed > 0 || settlement.prepayAdded > 0) && !customerId) {
    throw new Error('预收必须记在客户名下，请先选择客户')
  }

  // 整单预扫：同一张单里的待加工要整单一起算，不能两行各把待加工算满。
  // 记录形状改了也要留着——它保证的是「整单能不能出货」的原子校验。
  let previewProducts = cloneList(products)
  let previewSkus = cloneList(skus || [])
  items.forEach(function (item) {
    const consumed = consumeSaleLine(previewProducts, previewSkus, item, now)
    previewProducts = consumed.products
    previewSkus = consumed.skus
  })

  let workingProducts = products
  let workingSkus = skus || []
  const lines = items.map(function (item) {
    const qty = round2(item.qty)
    const unitPrice = round2(item.unitPrice)
    const consumed = consumeSaleLine(workingProducts, workingSkus, item, now)
    workingProducts = consumed.products
    workingSkus = consumed.skus
    return {
      lineId: nextId(),
      productId: consumed.product.id,
      productName: consumed.product.name,
      sku: consumed.skuCode,
      skuId: consumed.skuId,
      color: consumed.color,
      size: consumed.size,
      qty: qty,
      unitPrice: unitPrice,
      costPrice: consumed.costPrice,
      amount: round2(qty * unitPrice),
      profit: round2((unitPrice - consumed.costPrice) * qty),
      allocations: consumed.allocations || [],
      returnedQty: 0,
      returnedAmount: 0
    }
  })

  const record = {
    id: String(orderId || ''),
    type: 'out',
    amount: sumBy(lines, 'amount'),
    profit: sumBy(lines, 'profit'),
    remark: String(payload.remark || '').trim(),
    customerId: customerId,
    customerName: String(payload.customerName || '').trim(),
    customerPhone: String(payload.customerPhone || '').trim(),
    customerAddress: String(payload.customerAddress || '').trim(),
    operatorOpenid: String(payload.operatorOpenid || ''),
    operatorName: String(payload.operatorName || '').trim().slice(0, 32),
    createdAt: now,
    lines: lines
  }

  applyPrepayFields(record, settlement)

  const nextRecords = [record].concat(records)
  // 抵扣额度依赖「此刻这个客户的预收余额」，那是折出来的，单条记录看不见 ——
  // 所以和收款超欠款那条线一样，走 delta 之后的全账户扫描来拦。
  assertAccountsAfter(ctx, nextRecords, null, record)

  return {
    products: workingProducts,
    skus: workingSkus,
    records: nextRecords,
    record: record,
    order: record
  }
}

function applyProcess(products, records, payload, now, id, skus) {
  return transferStock(products, records, payload, now, id, skus, true)
}

function applyConvert(products, records, payload, now, id, skus) {
  return transferStock(products, records, payload, now, id, skus, false)
}

function transferStock(products, records, payload, now, id, skus, processing) {
  const qty = round2(payload.qty)
  if (qty <= 0) {
    throw new Error('改规格数量必须大于 0')
  }

  const index = products.findIndex(function (item) {
    return item.id === payload.productId
  })
  if (index < 0) {
    throw new Error('商品不存在')
  }
  const product = Object.assign({}, products[index])
  if (!productHasSpecs(product)) {
    throw new Error('普通商品不用改规格')
  }

  const skuList = (skus || []).slice()
  const from = processing ? findBlankSku(skuList, product.id) : skuList.find(function (item) {
    return item.id === payload.fromSkuId
  })
  const to = skuList.find(function (item) {
    return item.id === payload.toSkuId
  })
  if (!from || !to || from.productId !== product.id || to.productId !== product.id) {
    throw new Error('规格不存在')
  }
  if (processing && (!isBlankProcess(product) || !from.isBlank || to.isBlank)) {
    throw new Error('请选择待加工商品及其成品规格')
  }
  if (!processing && (from.isBlank || to.isBlank)) {
    throw new Error('待加工库存不能改规格，请在销售时选规格')
  }
  if (from.id === to.id) {
    throw new Error('请选择不同的规格')
  }
  if (from.stock < qty) {
    throw new Error(stockLabel(product, from) + ' 库存不足，当前库存 ' + from.stock)
  }

  const costPrice = from.costPrice
  addSkuStock(skuList, from.id, -qty, now, null, product)
  addSkuStock(skuList, to.id, qty, now, costPrice, product)
  product.stock = productStockFromSkus(skuList, product.id)
  product.updatedAt = now
  const nextProducts = products.slice()
  nextProducts[index] = product

  const record = {
    id: id,
    type: 'convert',
    amount: 0,
    profit: 0,
    remark: String(payload.remark || '').trim(),
    createdAt: now,
    lines: [{
      lineId: id,
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      skuId: to.id,
      color: to.color,
      size: to.size,
      fromSkuId: from.id,
      fromBeforeStock: from.stock,
      beforeStock: to.stock,
      beforeCost: to.costPrice,
      fromColor: from.color,
      fromSize: from.size,
      toSkuId: to.id,
      qty: qty,
      unitPrice: 0,
      costPrice: costPrice,
      amount: 0,
      profit: 0
    }]
  }
  if (processing) record.convertKind = 'process'

  return {
    products: nextProducts,
    skus: skuList,
    records: [record].concat(records),
    record: record
  }
}

function applyAdjust(products, records, payload, now, id, skus) {
  const direction = payload && payload.direction
  if (direction !== 'in' && direction !== 'out') {
    throw new Error('请选择入库或出库')
  }
  const type = direction === 'out' ? 'adjust_out' : 'adjust_in'
  const qty = round2(payload.qty)
  if (qty <= 0) {
    throw new Error('调整数量必须大于 0')
  }
  const reason = String(payload.reason || '').trim()
  if (!adjustReasonAllowed(type, reason)) {
    throw new Error('请选择原因')
  }
  const remark = String(payload.remark || '').trim()
  if (reason === 'other' && !remark) {
    throw new Error('选择其他时请填写备注')
  }

  const index = products.findIndex(function (item) {
    return item.id === payload.productId
  })
  if (index < 0) {
    throw new Error('商品不存在')
  }
  const product = products[index]
  const line = {
    lineId: id,
    productId: product.id,
    productName: product.name,
    sku: product.sku,
    skuId: '',
    color: '',
    size: '',
    qty: qty,
    unitPrice: 0,
    costPrice: 0,
    amount: 0,
    profit: 0,
    reason: reason
  }
  const record = {
    id: id,
    type: type,
    amount: 0,
    profit: 0,
    remark: remark,
    createdAt: now,
    lines: [line]
  }

  if (productHasSpecs(product)) {
    if (!payload.skuId) {
      throw new Error(specSelectHint(product) || '请选择规格')
    }
    const sku = (skus || []).find(function (item) {
      return item.id === payload.skuId
    })
    if (!sku || sku.productId !== product.id) {
      throw new Error('规格不存在')
    }
    if (!isBlankProcess(product) && sku.isBlank) {
      throw new Error('分规格现货没有待加工格')
    }
    line.skuId = sku.id
    line.sku = product.sku
    if (!sku.isBlank) {
      line.color = sku.color
      line.size = sku.size
    }
  }

  const stockDelta = type === 'adjust_in' ? qty : -qty
  const adjusted = adjustStock(products, skus, line, stockDelta, now)
  return {
    products: adjusted.products,
    skus: adjusted.skus,
    records: [record].concat(records),
    record: record
  }
}

function restockLine(products, skus, line, qty, now, costPrice) {
  const index = products.findIndex(function (item) {
    return item.id === line.productId
  })
  if (index < 0) {
    throw new Error('商品已删除，不能改库存')
  }
  const product = Object.assign({}, products[index])
  const skuList = (skus || []).slice()
  const delta = round2(qty)
  if (line.skuId) {
    addSkuStock(skuList, line.skuId, delta, now, delta > 0 ? costPrice : null, product)
    product.stock = productStockFromSkus(skuList, product.id)
  } else if (productHasSpecs(product)) {
    throw new Error(specSelectHint(product) || '请选择规格')
  } else {
    const nextStock = round2(product.stock + delta)
    if (nextStock < 0) {
      throw new Error(product.name + ' 库存不足，当前库存 ' + product.stock)
    }
    product.stock = nextStock
  }
  product.updatedAt = now
  const nextProducts = products.slice()
  nextProducts[index] = product
  return { products: nextProducts, skus: skuList }
}

// records 是「调用方已加载好的销售单」，不是全量流水：2b-1 起流水在 ledger_records
// 集合里，按 lines[] 里的字段全表找一条销售行需要多键索引。所以 saleOrderId 必填，
// 缺了直接报错，不再退化成全表扫描。
function findSaleLine(records, saleOrderId, saleLineId) {
  const orderId = String(saleOrderId || '')
  const lineId = String(saleLineId || '')
  if (!orderId) {
    throw new Error('退货请指明销售单')
  }
  let found = null
  ;(records || []).forEach(function (item) {
    if (found || item.type !== 'out') return
    if (orderId && item.id !== orderId) return
    const lines = recordLines(item)
    if (!lineId) {
      if (!orderId || lines.length !== 1) return
      found = { record: item, line: lines[0] }
      return
    }
    const line = lines.find(function (row) {
      return String(row.lineId || '') === lineId
    })
    if (line) found = { record: item, line: line }
  })
  if (!found) {
    throw new Error('销售流水不存在')
  }
  return found
}

// returnedQty / returnedAmount 是销售行和退货行之间的双向一致性：新增退货加、
// 删退货减、改退货同步改，两个维度都要对上。returnedAmount 按退货单实际金额
// （行 amount）累加，让「已退货值」由构造恒等于 Σ退货额；老行缺这个字段时
// 先按 returnedQty × 当前单价回推出底数再累加（读时兜底口径，见 returnedAmountOfSale）。
function patchSaleLineReturned(records, saleOrderId, saleLineId, deltaQty, deltaAmount) {
  const orderId = String(saleOrderId || '')
  const lineId = String(saleLineId || '')
  if (!orderId || !lineId || (!deltaQty && !deltaAmount)) return records
  return records.map(function (item) {
    if (item.type !== 'out' || item.id !== orderId) return item
    return Object.assign({}, item, {
      lines: recordLines(item).map(function (line) {
        if (String(line.lineId || '') !== lineId) return line
        const base = (line.returnedAmount == null || line.returnedAmount === '')
          ? round2(toNumber(line.returnedQty) * toNumber(line.unitPrice))
          : round2(line.returnedAmount)
        return Object.assign({}, line, {
          returnedQty: round2(toNumber(line.returnedQty) + toNumber(deltaQty)),
          returnedAmount: round2(base + toNumber(deltaAmount || 0))
        })
      })
    })
  })
}

// records = 调用方已加载的被退销售单（生产路径最多 1 张，因为一次退货不跨单）。
// ctx（可选）= { accounts }，见 assertAccountsAfter。
function applyReturnOrder(products, records, payload, now, nextId, skus, ctx) {
  const items = (payload.items || []).filter(function (item) {
    return round2(item.qty) > 0
  })
  if (!items.length) {
    throw new Error('请填写退货数量')
  }

  let workingProducts = products
  let workingSkus = skus || []
  let nextRecords = (records || []).slice()
  let saleOrderId = ''
  let saleHead = null
  const lines = []

  items.forEach(function (item) {
    const located = findSaleLine(nextRecords, item.saleOrderId, item.saleLineId || item.saleRecordId)
    if (saleOrderId && located.record.id !== saleOrderId) {
      throw new Error('一次退货只能退同一张销售单')
    }
    saleOrderId = located.record.id
    saleHead = located.record
    const qty = round2(item.qty)
    const remain = returnableQty(located.line)
    if (qty > remain) {
      throw new Error('退货不能超过可退数量 ' + remain)
    }
    // 退货原样入库：按卖出时那一格回到现货，不夹带换格。
    const restocked = restockLine(workingProducts, workingSkus, located.line, qty, now, located.line.costPrice)
    workingProducts = restocked.products
    workingSkus = restocked.skus
    nextRecords = patchSaleLineReturned(nextRecords, located.record.id, located.line.lineId,
      qty, round2(qty * toNumber(located.line.unitPrice)))
    const unitPrice = toNumber(located.line.unitPrice)
    const costPrice = toNumber(located.line.costPrice)
    lines.push({
      lineId: nextId(),
      productId: located.line.productId,
      productName: located.line.productName,
      sku: located.line.sku || '',
      skuId: located.line.skuId || '',
      color: located.line.color || '',
      size: located.line.size || '',
      qty: qty,
      unitPrice: unitPrice,
      costPrice: costPrice,
      amount: round2(qty * unitPrice),
      profit: round2((unitPrice - costPrice) * qty * -1),
      saleOrderId: located.record.id,
      saleLineId: String(located.line.lineId || '')
    })
  })

  const record = {
    id: nextId(),
    type: 'return',
    amount: sumBy(lines, 'amount'),
    profit: sumBy(lines, 'profit'),
    remark: String(payload.remark || '').trim(),
    customerId: saleHead.customerId || '',
    customerName: saleHead.customerName || '',
    customerPhone: saleHead.customerPhone || '',
    customerAddress: saleHead.customerAddress || '',
    createdAt: now,
    lines: lines
  }
  // 被退销售单此刻的 returnedQty 已经包含本单，减掉本单才是「除本单以外已退的」
  //
  // **不要**为了躲开 returnedAmountOfSale 的兜底，改成在这里把同单全部退货单
  // 加载进来现算 othersReturned。理由是代价不对等：repriceSaleReturns 现在按
  // Σ退货额 覆盖 returnedAmount（不再是「原值 + 差额」），凡是改过一次单的老单
  // 都会就地 materialize 成真值，而没改过的老单里 P8（缺 returnedAmount）单独出现
  // 时兜底值本来就等于真值 —— 危险的只有 P8 × P14 那个交集，它由**阶段 0 预检**
  // （checkLedger -> blockingOf）列为阻塞项；blockingOf 不在 migrateRecords 的
  // V4-V12 里跑，所以这条路是「预检拦住的」不是「迁移拦住的」。为这条路，在 addReturn
  // 这条最热的写路径上多加一次 returnsOfSale 查询，事务写放大和查询次数都要涨。
  const patchedSale = nextRecords.find(function (item) {
    return item.id === saleOrderId
  })
  const refund = returnCashRefund(
    patchedSale,
    record.amount,
    round2(returnedAmountOfSale(patchedSale) - record.amount)
  )
  record.paidAmount = refund.cash
  if (refund.prepayRefund > 0) record.prepayRefund = refund.prepayRefund
  nextRecords = [record].concat(nextRecords)
  assertAccountsAfter(ctx, nextRecords, null, record)
  return {
    products: workingProducts,
    skus: workingSkus,
    records: nextRecords,
    record: record,
    recordsCreated: [record]
  }
}

function applyReturn(products, records, payload, now, id, skus) {
  const qty = round2(payload.qty)
  if (qty <= 0) {
    throw new Error('退货数量必须大于 0')
  }
  // applyReturnOrder 先取行号再取单号：第一次给行、第二次把 id 留给退货单本身
  let calls = 0
  return applyReturnOrder(products, records, {
    remark: payload.remark,
    items: [{
      saleOrderId: payload.saleOrderId,
      saleLineId: payload.saleLineId || payload.saleRecordId,
      qty: qty
    }]
  }, now, function () {
    calls += 1
    return calls === 1 ? String(id) + '-1' : String(id)
  }, skus)
}

function orderProductTitle(lines) {
  const names = []
  ;(lines || []).forEach(function (item) {
    const name = item.productName || ''
    if (name && names.indexOf(name) < 0) names.push(name)
  })
  const lineCount = (lines || []).length
  if (names.length <= 2) return names.join('、')
  return names[0] + '、' + names[1] + ' 等' + lineCount + '种'
}

// ---------------------------------------------------------------------------
// 老数据读时自愈：把「一行商品一条记录」归并成「一张单一条记录」
// ---------------------------------------------------------------------------

function needsRecordMigration(records) {
  return (records || []).some(function (item) {
    return !Array.isArray(item && item.lines)
  })
}

function legacyLine(old) {
  const line = {
    lineId: String((old && old.id) || ''),
    productId: (old && old.productId) || '',
    productName: (old && old.productName) || '',
    sku: (old && old.sku) || '',
    skuId: (old && old.skuId) || '',
    color: (old && old.color) || '',
    size: (old && old.size) || '',
    qty: round2(old && old.qty),
    unitPrice: round2(old && old.unitPrice),
    costPrice: round2(old && old.costPrice),
    amount: round2(old && old.amount),
    profit: round2(old && old.profit)
  }
  if (old.type === 'out') {
    line.allocations = (old.allocations || []).map(function (row) {
      return Object.assign({}, row)
    })
    line.returnedQty = 0
    line.returnedAmount = 0
  } else if (old.type === 'return') {
    line.saleOrderId = ''
    line.saleLineId = String(old.saleRecordId || '')
  } else if (old.type === 'convert') {
    line.fromSkuId = old.fromSkuId || ''
    line.fromColor = old.fromColor || ''
    line.fromSize = old.fromSize || ''
    line.toSkuId = old.toSkuId || ''
  } else if (old.type === 'adjust_in' || old.type === 'adjust_out') {
    line.reason = old.reason || ''
  }
  return line
}

function legacyOrder(items) {
  const first = items[0]
  const type = first.type
  const moneyOnly = type === 'pay' || type === 'opening'
  const record = {
    id: type === 'out'
      ? String(first.orderId || first.id || '')
      : String(first.id || ''),
    type: type,
    amount: sumBy(items, 'amount'),
    profit: sumBy(items, 'profit'),
    remark: first.remark || '',
    createdAt: toNumber(first.createdAt),
    lines: moneyOnly ? [] : items.map(legacyLine)
  }
  // 进货 / 改规格 / 库存调整没有客户，不给单头塞空字段
  if (isCustomerAccountRecord(record)) {
    record.customerId = first.customerId || ''
    record.customerName = first.customerName || ''
    record.customerPhone = first.customerPhone || ''
    record.customerAddress = first.customerAddress || ''
  }
  // 迁移是「写」：只写新字段、抹掉老的 payType，一条流水不留两份结算数据。
  // 老的一行一记录，各行结算相加就是整单结算（和 main 的 groupRecords 同一口径）。
  if (type === 'out' || type === 'return') {
    record.paidAmount = round2(items.reduce(function (sum, row) {
      return sum + settledAmount(row)
    }, 0))
  }
  if (type === 'out') {
    record.operatorOpenid = first.operatorOpenid || ''
    record.operatorName = String(first.operatorName || '').trim().slice(0, 32)
  }
  return record
}

// 老退货行用 saleRecordId 指向老销售行的 id，迁移后那个 id 变成了 line.lineId。
// returnedQty / returnedAmount 一起回填，金额用退货行自己的 amount，
// 让「已退货值」由构造恒等于 Σ退货额。
function backfillReturnedQty(records, converted) {
  const index = Object.create(null)
  records.forEach(function (record) {
    if (record.type !== 'out') return
    recordLines(record).forEach(function (line) {
      const key = String(line.lineId || '')
      if (key) index[key] = { record: record, line: line }
    })
  })
  records.forEach(function (record, at) {
    if (record.type !== 'return' || !converted[at]) return
    recordLines(record).forEach(function (line) {
      const found = index[String(line.saleLineId || '')]
      if (!found) return
      line.saleOrderId = found.record.id
      found.line.returnedQty = round2(toNumber(found.line.returnedQty) + toNumber(line.qty))
      found.line.returnedAmount = round2(toNumber(found.line.returnedAmount) + toNumber(line.amount))
    })
  })
}

// 归并的分组结果。「哪几条老记录会被并成一条」这条规则**只有这一份定义**，
// migrateRecordShape 和 utils/ledger-shard.js 的分片规划都从这里取：
// recordGroups(records)[i] 和 migrateRecordShape(records)[i] 逐位对应。
function recordGroups(records) {
  const groups = []
  const byKey = Object.create(null)
  ;(records || []).forEach(function (item, at) {
    if (item && Array.isArray(item.lines)) {
      groups.push({ items: [item], ready: true })
      return
    }
    // 只有销售是多行的：老退货 / 老改规格等各自成单，和现在列表里看到的一样。
    // 兜底规则照抄老的 saleOrderIdOf：orderId || id，否则老单会静默散架。
    const key = item.type === 'out'
      ? 'out' + String(item.orderId || item.id || '')
      : 'one' + String(item.id || at)
    if (byKey[key]) {
      byKey[key].items.push(item)
      return
    }
    const group = { items: [item], ready: false }
    byKey[key] = group
    groups.push(group)
  })
  return groups
}

function migrateRecordShape(records) {
  const groups = recordGroups(records)

  const converted = groups.map(function (group) {
    return !group.ready
  })
  const migrated = groups.map(function (group) {
    if (group.ready) return group.items[0]
    // 老记录是 unshift 进数组的，组内倒着排；反过来才是开单时的行顺序
    return legacyOrder(group.items.slice().reverse())
  })
  backfillReturnedQty(migrated, converted)
  return migrated
}

function receivableAt(records, customerId, at) {
  if (!customerId) return 0
  const ts = toNumber(at)
  return summarizeCustomerAccount(records.filter(function (item) {
    return toNumber(item.createdAt) <= ts
  }), customerId).receivable
}

function stockLabel(product, sku) {
  if (sku && sku.isBlank) {
    return (product && product.name ? product.name : '') + ' ' + blankStockLabel()
  }
  if (sku) {
    const spec = specText(sku.color, sku.size)
    return spec ? product.name + ' ' + spec : product.name
  }
  return product.name
}

function adjustStock(products, skus, line, delta, now) {
  const qtyDelta = round2(delta)
  if (!qtyDelta) {
    return { products: products, skus: skus || [] }
  }

  const index = products.findIndex(function (item) {
    return item.id === line.productId
  })
  if (index < 0) {
    throw new Error('商品已删除，不能改数量')
  }

  const product = Object.assign({}, products[index])
  const skuList = (skus || []).slice()

  if (line.skuId) {
    const skuIndex = skuList.findIndex(function (item) {
      return item.id === line.skuId
    })
    if (skuIndex < 0 || skuList[skuIndex].productId !== product.id) {
      throw new Error('规格不存在')
    }
    const sku = Object.assign({}, skuList[skuIndex])
    const nextStock = round2(sku.stock + qtyDelta)
    if (nextStock < 0) {
      throw new Error(stockLabel(product, sku) + ' 库存不足，当前库存 ' + sku.stock)
    }
    sku.stock = nextStock
    sku.updatedAt = now
    skuList[skuIndex] = sku
    product.stock = productStockFromSkus(skuList, product.id)
  } else if (productHasSpecs(product)) {
    throw new Error(specSelectHint(product) || '请选择规格')
  } else {
    const nextStock = round2(product.stock + qtyDelta)
    if (nextStock < 0) {
      throw new Error(product.name + ' 库存不足，当前库存 ' + product.stock)
    }
    product.stock = nextStock
  }

  product.updatedAt = now
  const nextProducts = products.slice()
  nextProducts[index] = product
  return {
    products: nextProducts,
    skus: skuList
  }
}

function compareRecordTime(a, b) {
  return toNumber(a.createdAt) - toNumber(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function hasCostSnapshot(record) {
  return (record.type === 'in' || record.type === 'convert') && firstLine(record).beforeStock != null
}

// 旧单没有成本快照。碰到后续有新式快照的商品，按实记数量倒推原单入库前的存量，
// 成本取当时最近一笔进货；没有更早进货时保留旧版「沿用本单进价」的口径。
function stockHistoryOrigin(existing, products, skus, records) {
  if (existing.type !== 'in' || hasCostSnapshot(existing)) return existing
  const line = firstLine(existing)
  const later = records.filter(function (record) { return compareRecordTime(record, existing) > 0 })
  if (!later.some(function (record) {
    return hasCostSnapshot(record) && recordLines(record).some(function (row) { return row.productId === line.productId })
  })) return existing
  const cell = line.skuId ? (skus || []).find(function (sku) { return sku.id === line.skuId })
    : products.find(function (product) { return product.id === line.productId })
  if (!cell) return existing
  let delta = line.qty
  later.forEach(function (record) {
    recordLines(record).forEach(function (row) {
      if (row.productId !== line.productId) return
      if (record.type === 'convert') {
        if (row.fromSkuId === line.skuId) delta -= row.qty
        if (row.toSkuId === line.skuId) delta += row.qty
      } else if (record.type === 'out' && row.allocations && row.allocations.length) {
        row.allocations.forEach(function (part) { if (part.skuId === line.skuId) delta -= part.qty })
      } else if ((row.skuId || '') === (line.skuId || '')) {
        if (record.type === 'out' || record.type === 'adjust_out') delta -= row.qty
        else if (record.type === 'in' || record.type === 'return' || record.type === 'adjust_in') delta += row.qty
      }
    })
  })
  const earlier = records.filter(function (record) { return compareRecordTime(record, existing) < 0 })
  const previous = latestPurchaseLine(earlier, line.productId, line.skuId)
  return Object.assign({}, existing, { lines: [Object.assign({}, line, {
    beforeStock: round2(cell.stock - delta), beforeCost: previous ? previous.unitPrice : line.unitPrice
  })] })
}

// 改动一笔进货或转格时，从它写入前的格子快照开始，同步重放原账与更正后的账。
// 销售按已记下的扣货分配走，退货按成交成本回格，已记销售的成本和毛利不参与重写。
function reviseStockHistory(products, skus, records, existing, replacement, now) {
  const cells = new Map()
  const changes = new Map()
  const touchedProducts = new Set()
  function cellKey(productId, skuId) { return JSON.stringify([productId, skuId || '']) }
  function getCell(productId, skuId) { return cells.get(cellKey(productId, skuId)) }
  function observe(productId, skuId, stock, cost, introduce) {
    let cell = getCell(productId, skuId)
    if (!cell && !introduce) return null
    if (!cell) {
      const baseline = { stock: toNumber(stock), cost: toNumber(cost) }
      cell = { productId: productId, skuId: skuId, original: Object.assign({}, baseline), revised: Object.assign({}, baseline) }
      cells.set(cellKey(productId, skuId), cell)
    } else {
      // 商品编辑可直接改格子的存量或进价。这次直接设置是独立操作，要在两份账上保留。
      if (stock != null && cell.original.stock !== stock) {
        cell.revised.stock = checkedStock(cell.revised.stock + stock - cell.original.stock)
        cell.original.stock = stock
      }
      if (cost != null && cell.original.cost !== cost) cell.revised.cost = cell.original.cost = cost
    }
    return cell
  }
  function checkedStock(value) {
    const stock = round2(value)
    if (stock < 0) throw new Error('库存不足，请先核对后续出入库')
    return stock
  }
  function move(position, qty, unitCost) {
    const stock = checkedStock(position.stock + qty)
    if (qty > 0 && unitCost != null && stock > 0) {
      position.cost = round2((position.stock * position.cost + qty * unitCost) / stock)
    }
    position.stock = stock
  }
  function moveBoth(cell, qty, unitCost) {
    if (!cell) return
    move(cell.original, qty, unitCost)
    move(cell.revised, qty, unitCost)
  }
  function replay(record, revised, first) {
    const adjusted = []
    let changed = false
    recordLines(record).forEach(function (line, i) {
      const patch = revised && recordLines(revised)[i]
      const pid = line.productId
      let updated = patch
      if (record.type === 'in') {
        const cell = observe(pid, line.skuId, line.beforeStock, line.beforeCost, first)
        if (cell) {
          if (first && !patch && existing.purchaseKind !== 'items' && !latestPurchaseLine(records, pid, line.skuId)) {
            // 老单最后一笔进货撤销后仍保留最近进价，沿用标准版原有口径。
            cell.revised.cost = line.unitPrice
          }
          if (patch) {
            updated = Object.assign({}, patch, { beforeStock: cell.revised.stock, beforeCost: cell.revised.cost })
            move(cell.revised, patch.qty)
            cell.revised.cost = patch.unitPrice
          }
          move(cell.original, line.qty)
          cell.original.cost = line.unitPrice
        }
      } else if (record.type === 'convert') {
        const source = observe(pid, line.fromSkuId, line.fromBeforeStock, line.costPrice, first)
        const target = observe(pid, line.toSkuId, line.beforeStock, line.beforeCost, first || !!source)
        if (source || target) {
          const revisedCost = source ? source.revised.cost : line.costPrice
          if (patch) {
            updated = Object.assign({}, patch, { costPrice: revisedCost })
            if (target) Object.assign(updated, { beforeStock: target.revised.stock, beforeCost: target.revised.cost })
            if (source) updated.fromBeforeStock = source.revised.stock
          }
          if (source) {
            move(source.original, -line.qty)
            if (patch) move(source.revised, -patch.qty)
          }
          if (target) {
            move(target.original, line.qty, line.costPrice)
            if (patch) move(target.revised, patch.qty, revisedCost)
          }
        }
      } else if (record.type === 'out' && line.allocations && line.allocations.length) {
        line.allocations.forEach(function (allocation) { moveBoth(getCell(pid, allocation.skuId), -allocation.qty) })
      } else {
        const cell = getCell(pid, line.skuId)
        if (record.type === 'return') moveBoth(cell, line.qty, line.skuId ? line.costPrice : null)
        if (record.type === 'adjust_in') moveBoth(cell, line.qty)
        if (record.type === 'out' || record.type === 'adjust_out') moveBoth(cell, -line.qty)
      }
      if (updated) adjusted.push(updated)
      if (updated !== patch && updated && Object.keys(updated).some(function (key) { return updated[key] !== patch[key] })) changed = true
    })
    if (revised && changed) changes.set(record.id, Object.assign({}, revised, { lines: adjusted }))
  }
  replay(existing, replacement, true)
  records.filter(function (record) { return compareRecordTime(record, existing) > 0 })
    .sort(compareRecordTime).forEach(function (record) { replay(record, record, false) })
  function updateCell(item, cell) {
    if (!cell) return item
    observe(cell.productId, cell.skuId, item.stock, item.costPrice, false)
    if (cell.revised.stock < 0) throw new Error('库存不足，请先核对后续出入库')
    touchedProducts.add(cell.productId)
    return Object.assign({}, item, { stock: cell.revised.stock, costPrice: cell.revised.cost, updatedAt: now })
  }
  cells.forEach(function (cell) {
    const owner = products.find(function (item) { return item.id === cell.productId })
    if (!owner && replacement) throw new Error('商品已删除，不能改库存')
    if (owner && cell.skuId && !(skus || []).some(function (item) { return item.id === cell.skuId })) {
      throw new Error('规格不存在')
    }
  })
  const nextSkus = (skus || []).map(function (sku) { return updateCell(sku, getCell(sku.productId, sku.id)) })
  const nextProducts = products.map(function (product) {
    if (!productHasSpecs(product)) return updateCell(product, getCell(product.id, ''))
    if (!touchedProducts.has(product.id)) return product
    const next = Object.assign({}, product, { stock: productStockFromSkus(nextSkus, product.id), updatedAt: now })
    const blank = findBlankSku(nextSkus, product.id)
    if (blank && getCell(product.id, blank.id)) next.costPrice = blank.costPrice
    return next
  })
  return {
    products: nextProducts, skus: nextSkus,
    records: records.map(function (record) { return changes.get(record.id) || record })
  }
}

function latestPurchaseLine(records, productId, skuId) {
  const candidates = records.filter(function (record) { return record.type === 'in' }).sort(compareRecordTime)
  for (let i = candidates.length - 1; i >= 0; i--) {
    const lines = recordLines(candidates[i])
    for (let n = lines.length - 1; n >= 0; n--) {
      if (lines[n].productId === productId && (lines[n].skuId || '') === (skuId || '')) return lines[n]
    }
  }
  return null
}

function applyLatestPurchaseCost(products, skus, records, productId, skuId, now) {
  const latest = latestPurchaseLine(records, productId, skuId)
  if (!latest) {
    return { products: products, skus: skus || [] }
  }
  const index = products.findIndex(function (item) {
    return item.id === productId
  })
  if (index < 0) {
    return { products: products, skus: skus || [] }
  }
  const product = Object.assign({}, products[index])
  const skuList = (skus || []).slice()
  const latestPrice = latest.unitPrice
  if (skuId) {
    const skuIndex = skuList.findIndex(function (item) {
      return item.id === skuId
    })
    if (skuIndex >= 0) {
      if (skuList[skuIndex].isBlank) product.costPrice = latestPrice
      skuList[skuIndex] = Object.assign({}, skuList[skuIndex], {
        costPrice: latestPrice,
        updatedAt: now
      })
    }
  } else if (!productHasSpecs(product)) {
    product.costPrice = latestPrice
    product.updatedAt = now
  }
  const nextProducts = products.slice()
  nextProducts[index] = product
  return {
    products: nextProducts,
    skus: skuList
  }
}

function assertReceivableValid(records) {
  assertAccountsValid(foldAccountTerms(records))
}

function syncProductStock(products, skus, productId, now) {
  const index = products.findIndex(function (item) {
    return item.id === productId
  })
  if (index < 0) return products
  const next = products.slice()
  next[index] = Object.assign({}, next[index], {
    stock: productStockFromSkus(skus, productId),
    updatedAt: now
  })
  return next
}

// 把某一条销售行的库存还回去：待加工按 allocations 原样退回各格，其余按规格格加回。
function releaseSaleLine(products, skus, line, now) {
  if (line.allocations && line.allocations.length) {
    const product = products.find(function (item) {
      return item.id === line.productId
    })
    const nextSkus = skus.slice()
    restoreAllocations(nextSkus, line.allocations, now, product)
    return {
      products: product ? syncProductStock(products, nextSkus, product.id, now) : products,
      skus: nextSkus
    }
  }
  const owner = products.find(function (item) {
    return item.id === line.productId
  })
  if (!owner) return { products: products, skus: skus }
  return adjustStock(products, skus, line, round2(line.qty), now)
}

function collectLineUpdates(existing, payload, missingMessage) {
  const lines = recordLines(existing)
  const updates = Object.create(null)
  if (payload.items && payload.items.length) {
    payload.items.forEach(function (item) {
      const lineId = String(item.id || item.lineId || '')
      const hit = lines.some(function (line) {
        return String(line.lineId || '') === lineId
      })
      if (!hit) {
        throw new Error('流水不存在')
      }
      updates[lineId] = item
    })
    return updates
  }
  if (lines.length !== 1) {
    throw new Error(missingMessage)
  }
  updates[String(lines[0].lineId || '')] = payload
  return updates
}

// records = 调用方已加载的相关流水（目标 1 条 + 被退销售单 ≤1 张 + 进货候选 ≤2 条），
// 不再是全量流水。ctx（可选）= { accounts }，见 assertAccountsAfter。
function updateRecord(products, records, payload, now, skus, ctx) {
  const id = String(payload.id || '')
  const index = records.findIndex(function (item) {
    return item.id === id
  })
  if (index < 0) {
    throw new Error('流水不存在')
  }

  const existing = records[index]
  const origin = stockHistoryOrigin(existing, products, skus, records)
  const existingLines = recordLines(existing)

  let next = Object.assign({}, existing)
  let nextProducts = products
  let nextSkus = skus || []
  let nextRecords = records.slice()
  // 改销售单单价时同单退货行跟着拨价（repriceSaleReturns）产生的变化。
  // 和后面整体重算的份额变化拼在一起过欠款校验，两段 delta 首尾相接。
  let repriceChanges = []

  if (existing.type === 'pay') {
    const amount = round2(payload.amount)
    if (amount <= 0) {
      throw new Error('收款金额必须大于 0')
    }
    // 「除本条之外的欠款」= 当前欠款 + 本条收款额（本条 pay 已经算进 accounts 了）
    // 「除本条之外的欠款」要把本条**冲欠款的那部分**加回来，不是整个 amount ——
    // 本条里记成预收的钱从来没冲过欠款，加回去会把上限抬高一截，改单时又能凭空
    // 多冲一笔。paidSum 那一侧减的就是 amount − prepayAdded，这里必须对称。
    const selfPaid = round2(toNumber(existing.amount) - toNumber(existing.prepayAdded))
    const cap = ctx && ctx.accounts
      ? round2(accountOf(ctx.accounts[existing.customerId]).receivable + selfPaid)
      : summarizeCustomerAccount(records.filter(function (item) {
        return item.id !== existing.id
      }), existing.customerId).receivable
    next.amount = amount
    // 改完之后重新分一次：超出「除本条外的欠款」的部分记预收。
    const nextPrepayAdded = amount > cap ? round2(amount - Math.max(0, cap)) : 0
    if (nextPrepayAdded > 0) next.prepayAdded = nextPrepayAdded
    else delete next.prepayAdded
    next.remark = String(payload.remark || '').trim()
  } else if (existing.type === 'opening') {
    const amount = round2(payload.amount)
    if (amount <= 0) {
      throw new Error('期初欠款必须大于 0')
    }
    next.amount = amount
    next.remark = String(payload.remark || '').trim()
  } else if (existing.type === 'in') {
    const updates = collectLineUpdates(existing, payload, '请逐行填写数量和进价')
    if (payload.items && new Set(payload.items.map(function (item) { return item.lineId || item.id })).size !== payload.items.length) {
      throw new Error('进货明细重复')
    }
    next.lines = existingLines.map(function (line) {
      const patch = updates[String(line.lineId || '')]
      if (!patch) return line
      const qty = round2(patch.qty)
      const unitPrice = round2(patch.unitPrice)
      if (qty <= 0) throw new Error('进货数量必须大于 0')
      if (patch.unitPrice == null || !Number.isFinite(Number(patch.unitPrice)) || patch.unitPrice === '' || unitPrice < 0) {
        throw new Error('请填写有效进价，进价不能为负数')
      }
      if (patch.productId && patch.productId !== line.productId || patch.skuId && patch.skuId !== line.skuId) {
        throw new Error('修改进货可调整数量和进价，更换商品或规格请重新记账')
      }
      return Object.assign({}, line, { qty: qty, unitPrice: unitPrice, costPrice: unitPrice, amount: round2(qty * unitPrice) })
    })
    next.amount = sumBy(next.lines, 'amount')
    next.remark = String(payload.remark || '').trim()
    if (!hasCostSnapshot(origin)) {
      const line = firstLine(existing)
      const adjusted = adjustStock(nextProducts, nextSkus, line, round2(next.lines[0].qty - line.qty), now)
      nextProducts = adjusted.products
      nextSkus = adjusted.skus
    }
  } else if (existing.type === 'out') {
    const updates = collectLineUpdates(existing, payload, '请逐行填写数量和售价')
    const customerId = String(payload.customerId || '')
    // 逐行就地改：每行先把自己占的货还回去，再按新数量重扣，
    // 所以两行都要同一商品的待加工时也不会各算满一遍。
    const nextLines = existingLines.map(function (line) {
      const patch = updates[String(line.lineId || '')]
      if (!patch) return line
      const qty = round2(patch.qty)
      const unitPrice = round2(patch.unitPrice)
      if (qty <= 0) {
        throw new Error('销售数量必须大于 0')
      }
      if (unitPrice < 0) {
        throw new Error('售价不能为负数')
      }
      const returned = round2(toNumber(line.returnedQty))
      if (qty < returned) {
        throw new Error('数量不能小于已退货 ' + returned)
      }
      const nextLine = Object.assign({}, line)
      // 这里**不**预先 materialize 缺失的 returnedAmount。老写法按 returnedQty ×
      // 改价前单价回推一个显式值，好让 repriceSaleReturns 只做加减 —— 但那个回推
      // 只在「这行的退货全按销售行当时的价开」时才等于真值，两套价的老单上它就是
      // 个错值，而落成显式值等于把错值固化进记录（P8 × P14）。
      // repriceSaleReturns 现在直接按 Σ退货额 覆盖，不需要原值，这一步是纯负担。
      if (line.allocations && line.allocations.length) {
        const released = releaseSaleLine(nextProducts, nextSkus, line, now)
        nextProducts = released.products
        nextSkus = released.skus
        const consumed = consumeSaleLine(nextProducts, nextSkus, {
          productId: line.productId,
          skuId: line.skuId,
          color: line.color,
          size: line.size,
          qty: qty
        }, now)
        nextProducts = consumed.products
        nextSkus = consumed.skus
        nextLine.allocations = consumed.allocations
        nextLine.costPrice = consumed.costPrice
        nextLine.profit = round2((unitPrice - consumed.costPrice) * qty)
      } else {
        const adjusted = adjustStock(nextProducts, nextSkus, line, round2(line.qty - qty), now)
        nextProducts = adjusted.products
        nextSkus = adjusted.skus
        nextLine.profit = round2((unitPrice - toNumber(line.costPrice)) * qty)
      }
      nextLine.qty = qty
      nextLine.unitPrice = unitPrice
      nextLine.amount = round2(qty * unitPrice)
      return nextLine
    })
    // 同单退货行的单价是从销售行复制来的派生值，销售行改了价就得跟着拨，
    // 否则同一张单里同一件商品有两套价（见 repriceSaleReturns）。销售行自己的
    // amount / profit 不受影响，拨的是退货行和销售行的 returnedAmount。
    const repriced = repriceSaleReturns(nextRecords, existing.id, nextLines)
    nextRecords = repriced.records
    repriceChanges = repriced.changes
    next.lines = repriced.lines
    next.amount = sumBy(repriced.lines, 'amount')
    next.profit = sumBy(repriced.lines, 'profit')
    next.remark = String(payload.remark || '').trim()
    const settlement = resolvePaidAmount(
      payload, next.amount, settledAmount(existing), existing.prepayUsed)
    assertCustomerForDebt(settlement, next.amount, customerId)
    if ((settlement.prepayUsed > 0 || settlement.prepayAdded > 0) && !customerId) {
      throw new Error('预收必须记在客户名下，请先选择客户')
    }
    applyPrepayFields(next, settlement)
    delete next.payType
    next.customerId = customerId
    next.customerName = String(payload.customerName || '').trim()
    next.customerPhone = String(payload.customerPhone || '').trim()
    next.customerAddress = String(payload.customerAddress || '').trim()
    if (Object.prototype.hasOwnProperty.call(payload, 'operatorOpenid')) {
      next.operatorOpenid = String(payload.operatorOpenid || '')
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'operatorName')) {
      next.operatorName = String(payload.operatorName || '').trim().slice(0, 32)
    }
  } else if (existing.type === 'return') {
    const updates = collectLineUpdates(existing, payload, '请逐行填写退货数量')
    const nextLines = existingLines.map(function (line) {
      const patch = updates[String(line.lineId || '')]
      if (!patch) return line
      const qty = round2(patch.qty)
      if (qty <= 0) {
        throw new Error('退货数量必须大于 0')
      }
      // 找不到被退销售行就必须停下来，**不能吞成 sale = null 放行**：
      // 吞掉的话可退上限检查和 patchSaleLineReturned 双双被跳过，改一下数量就能
      // 凭空入库、把退货单金额抬到任意值，而被退销售行的 returnedQty 原样不动
      // （见 2b-1a 审计阻塞 2）。老退货行 saleOrderId 为空时宁可改不了，
      // 也不能算错一笔钱和一批货。
      const sale = findSaleLine(nextRecords, line.saleOrderId, line.saleLineId)
      // 本条退货已经算进销售行的 returnedQty 里，加回来才是「除本条外」的可退数量
      const remain = round2(returnableQty(sale.line) + toNumber(line.qty))
      if (qty > remain) {
        throw new Error('退货不能超过可退数量 ' + remain)
      }
      const delta = round2(qty - toNumber(line.qty))
      const restocked = restockLine(nextProducts, nextSkus, line, delta, now, line.costPrice)
      nextProducts = restocked.products
      nextSkus = restocked.skus
      nextRecords = patchSaleLineReturned(nextRecords, sale.record.id, sale.line.lineId,
        delta, round2(round2(qty * toNumber(line.unitPrice)) - toNumber(line.amount)))
      const unitPrice = toNumber(line.unitPrice)
      const costPrice = toNumber(line.costPrice)
      return Object.assign({}, line, {
        qty: qty,
        amount: round2(qty * unitPrice),
        profit: round2((unitPrice - costPrice) * qty * -1),
        saleOrderId: sale.record.id
      })
    })
    next.lines = nextLines
    next.amount = sumBy(nextLines, 'amount')
    next.profit = sumBy(nextLines, 'profit')
    next.remark = String(payload.remark || '').trim()
    // 改退货数量会改欠款冲抵。找得到被退销售单时这里**不算** paidAmount，
    // 交给拼接后的整体重算（recomputeSaleReturns 把本单和兄弟份额一起拨对）；
    // 找不到（老退货行没有 saleOrderId）才走 fallback：把原结算夹到新金额内。
    const saleId = String((nextLines[0] || {}).saleOrderId || '')
    const patchedSale = saleId ? nextRecords.find(function (item) {
      return item.id === saleId
    }) : null
    if (!patchedSale) {
      const kept = round2(settledAmount(existing))
      next.paidAmount = kept > next.amount ? next.amount : kept
    }
    delete next.payType
  } else if (existing.type === 'convert') {
    const line = Object.assign({}, firstLine(existing))
    const qty = round2(payload.qty)
    if (qty <= 0) {
      throw new Error('改规格数量必须大于 0')
    }
    if (!hasCostSnapshot(existing)) {
      const product = nextProducts.find(function (item) { return item.id === line.productId })
      nextSkus = nextSkus.slice()
      const delta = round2(qty - line.qty)
      addSkuStock(nextSkus, line.fromSkuId, -delta, now, delta < 0 ? line.costPrice : null, product)
      addSkuStock(nextSkus, line.toSkuId, delta, now, delta > 0 ? line.costPrice : null, product)
      if (product) nextProducts = syncProductStock(nextProducts, nextSkus, product.id, now)
    }
    line.qty = qty
    next.lines = [line]
    next.remark = String(payload.remark || '').trim()
  } else if (isAdjust(existing)) {
    const line = Object.assign({}, firstLine(existing))
    if (payload.type && payload.type !== existing.type) {
      throw new Error('不能改调整方向，请删除后重记')
    }
    if (payload.direction === 'in' || payload.direction === 'out') {
      const nextType = payload.direction === 'out' ? 'adjust_out' : 'adjust_in'
      if (nextType !== existing.type) {
        throw new Error('不能改调整方向，请删除后重记')
      }
    }
    if (payload.productId && payload.productId !== line.productId) {
      throw new Error('不能改调整方向，请删除后重记')
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'skuId')
      && String(payload.skuId || '') !== String(line.skuId || '')) {
      throw new Error('不能改调整方向，请删除后重记')
    }
    const qty = round2(payload.qty)
    if (qty <= 0) {
      throw new Error('调整数量必须大于 0')
    }
    const reason = payload.reason != null ? String(payload.reason).trim() : line.reason
    if (!adjustReasonAllowed(existing.type, reason)) {
      throw new Error('请选择原因')
    }
    const remark = String(payload.remark != null ? payload.remark : (existing.remark || '')).trim()
    if (reason === 'other' && !remark) {
      throw new Error('选择其他时请填写备注')
    }
    const stockDelta = isInboundStock(existing)
      ? round2(qty - line.qty)
      : round2(line.qty - qty)
    const adjusted = adjustStock(nextProducts, nextSkus, line, stockDelta, now)
    nextProducts = adjusted.products
    nextSkus = adjusted.skus
    line.qty = qty
    line.reason = reason
    line.unitPrice = 0
    line.costPrice = 0
    line.amount = 0
    line.profit = 0
    next.lines = [line]
    next.remark = remark
    next.amount = 0
    next.profit = 0
  } else {
    throw new Error('流水不存在')
  }

  const at = nextRecords.findIndex(function (item) {
    return item.id === existing.id
  })
  nextRecords[at] = next

  // 改销售单（有退货）或改退货单：牵一发动全身，把该销售单的全部退货单按记账
  // 顺序整体重算（拆分不变量的根治，见 recomputeSaleReturns）。改销售单时上面
  // 已经先拨过一次价（repriceSaleReturns），两段变化首尾相接：原状 → 拨完价 →
  // 分完份额，applyTermsDelta 按序套下来正好等于原状 → 末态。改进货 / 收款 /
  // 期初 / 改规格 / 调整不碰退货拆分，splitChanges 恒为空。
  //
  // **两支都必须 concat，不能覆盖。** 前置 delta（拨价）和份额重算的 delta 是
  // 首尾相接的两段，覆盖掉前一段，assertAccountsAfterAll 的欠款校验就会静默漏掉
  // 中间那一截。今天退货那一支的 repriceChanges 恒为空（拨价只在 existing.type
  // === 'out' 时发生，而记录 type 改不了），所以覆盖和拼接同值 —— 但那是巧合，
  // 不是不变量：谁以后让改退货单也产生前置 delta，覆盖就当场变成错账。
  //
  // 重算的门必须和拨价**同源**：拨过价就一定要重算份额（欠款基准 D 和 Σ退货额
  // 两头都动了）。不能只看销售行的 returnedQty —— 那个字段本身可能是不准的
  //（预检 P8 returnedMismatch：销售行谎报或漏记 returnedQty），而拨价是按
  // 「退货行的 saleLineId 命中销售行」触发的。两者不同步时只拨价不重算，退货单的
  // amount 被拨走、paidAmount 留在原地，拆分不变量当场破裂。P8 是阻塞项，迁移
  // 那一刻拦得住，但迁移之后没有任何一处再查它。
  let splitChanges = repriceChanges
  if (next.type === 'out' && (repriceChanges.length || recordLines(next).some(function (line) {
    return toNumber(line.returnedQty) > 0
  }))) {
    const recomputed = recomputeSaleReturns(nextRecords, next)
    nextRecords = recomputed.records
    splitChanges = splitChanges.concat(recomputed.changes)
  } else if (next.type === 'return') {
    const sale = saleOrderOfReturn(nextRecords, next)
    if (sale) {
      const recomputed = recomputeSaleReturns(nextRecords, sale)
      nextRecords = recomputed.records
      splitChanges = splitChanges.concat(recomputed.changes)
    }
  }

  if (hasCostSnapshot(origin)) {
    const revised = reviseStockHistory(products, skus, nextRecords, origin, next, now)
    nextProducts = revised.products
    nextSkus = revised.skus
    nextRecords = revised.records
    next = nextRecords.find(function (record) { return record.id === existing.id })
  } else if (existing.type === 'in') {
    const line = firstLine(next)
    const costed = applyLatestPurchaseCost(nextProducts, nextSkus, nextRecords, line.productId, line.skuId, now)
    nextProducts = costed.products
    nextSkus = costed.skus
  }

  assertAccountsAfterAll(ctx, nextRecords, [{ before: existing, after: next }].concat(splitChanges))

  return {
    products: nextProducts,
    skus: nextSkus,
    records: nextRecords,
    record: next
  }
}

function restoreRecordStock(products, skus, existing, now) {
  let nextProducts = products
  let nextSkus = (skus || []).slice()
  const type = existing.type

  recordLines(existing).forEach(function (line) {
    if (type === 'out') {
      const released = releaseSaleLine(nextProducts, nextSkus, line, now)
      nextProducts = released.products
      nextSkus = released.skus
      return
    }
    if (type === 'in' || isAdjust(existing)) {
      const product = nextProducts.find(function (item) {
        return item.id === line.productId
      })
      if (!product) return
      const stockDelta = isInboundStock(existing) ? round2(-line.qty) : round2(line.qty)
      const adjusted = adjustStock(nextProducts, nextSkus, line, stockDelta, now)
      nextProducts = adjusted.products
      nextSkus = adjusted.skus
      return
    }
    if (type === 'return') {
      const restocked = restockLine(nextProducts, nextSkus, line, round2(-line.qty), now, line.costPrice)
      nextProducts = restocked.products
      nextSkus = restocked.skus
      return
    }
    if (type === 'convert') {
      const product = nextProducts.find(function (item) {
        return item.id === line.productId
      })
      addSkuStock(nextSkus, line.toSkuId, -line.qty, now, null, product)
      addSkuStock(nextSkus, line.fromSkuId, line.qty, now, line.costPrice, product)
      if (product) {
        nextProducts = syncProductStock(nextProducts, nextSkus, product.id, now)
      }
    }
  })

  return {
    products: nextProducts,
    skus: nextSkus
  }
}

// records 口径同 updateRecord：调用方已加载的相关流水，不是全量。
function deleteRecord(products, records, id, now, skus, ctx) {
  const existing = records.find(function (item) {
    return item.id === id
  })
  if (!existing) {
    throw new Error('流水不存在')
  }

  if (existing.type === 'out') {
    const hasReturn = recordLines(existing).some(function (line) {
      return toNumber(line.returnedQty) > 0
    })
    if (hasReturn) {
      throw new Error('请先删除退货记录')
    }
  }

  const origin = stockHistoryOrigin(existing, products, skus, records)
  const restored = hasCostSnapshot(origin) ? { products: products, skus: skus || [] }
    : restoreRecordStock(products, skus || [], existing, now)
  let nextProducts = restored.products
  let nextSkus = restored.skus

  let nextRecords = records.filter(function (item) {
    return item.id !== existing.id
  })

  // 删退货要把被退销售行的已退数量和金额减回去，否则可退数量会算错还不报错；
  // 先 patch 再整体重算剩余兄弟退货单的份额，顺序不能反（重算读的是 patch 后的
  // 销售行，而且被删的那张必须已经不在兄弟列表里）。
  let splitChanges = []
  if (existing.type === 'return') {
    recordLines(existing).forEach(function (line) {
      nextRecords = patchSaleLineReturned(nextRecords, line.saleOrderId, line.saleLineId,
        round2(-line.qty), round2(-toNumber(line.amount)))
    })
    const sale = saleOrderOfReturn(nextRecords, existing)
    if (sale) {
      const recomputed = recomputeSaleReturns(nextRecords, sale)
      nextRecords = recomputed.records
      splitChanges = recomputed.changes
    }
  }

  if (hasCostSnapshot(origin)) {
    const revised = reviseStockHistory(products, skus, nextRecords, origin, null, now)
    nextProducts = revised.products
    nextSkus = revised.skus
    nextRecords = revised.records
  } else if (existing.type === 'in') {
    const line = firstLine(existing)
    const costed = applyLatestPurchaseCost(nextProducts, nextSkus, nextRecords, line.productId, line.skuId, now)
    nextProducts = costed.products
    nextSkus = costed.skus
  }

  assertAccountsAfterAll(ctx, nextRecords, [{ before: existing, after: null }].concat(splitChanges))

  return {
    products: nextProducts,
    skus: nextSkus,
    records: nextRecords
  }
}

// 2b-2b：首页看板不再吃「整本流水」。
//
//   recent —— 服务端按 sortKey 倒序给的**一页**，只用来列「最近流水」。
//   today  —— 服务端按客户端给的 dayStart 现算的今日五数（todayTotals），
//             算不出来时传 null，页面显示「—」而**不是 0**（0 是会被当真的错数）。
//   totals —— accounts / aggregate 的投影，全店欠款的唯一来源。
//
// **不再有 getTotalReceivable(records) 兜底**：分页之后 records 只剩一页，
// 兜底会算出一个偏小的欠款，比没有更糟。
//
// now 留在签名里只为调用点稳定：今日的口径已经整个搬到服务端（它拿的是客户端
// 给的 dayStart），这里一个时间判断都不做了。
function getDashboard(products, recent, now, skus, totals, today) {
  const alerts = products.filter(function (item) {
    return isLowStock(item, skus)
  }).sort(function (a, b) {
    return a.stock - b.stock
  })
  const todayAvailable = !!today

  return {
    productCount: products.length,
    totalStock: round2(products.reduce(function (sum, item) {
      return sum + toNumber(item.stock)
    }, 0)),
    todayAvailable: todayAvailable,
    // 看板 hero 的「今日应收」就是 todaySalesAmount，不另开一个字段：同一个数
    // 两个标签（四宫格时代叫「今日销售」），开两份就多一处要对账的地方。
    todaySalesAmount: todayAvailable ? today.salesAmount : null,
    todayReceivedAmount: todayAvailable ? today.receivedAmount : null,
    todayUnreceivedAmount: todayAvailable ? today.unreceivedAmount : null,
    todayProfit: todayAvailable ? today.profit : null,
    todayInAmount: todayAvailable ? today.inAmount : null,
    todayInCount: todayAvailable ? today.inCount : null,
    totalReceivable: totals ? totals.receivable : 0,
    alertCount: alerts.length,
    alerts: alerts,
    recent: (recent || []).slice(0, 10)
  }
}

// 「今日五数」的定义：应收（= 销售额，扣退货）/ 实收 / 未收 / 毛利 / 进货额，
// 截至 dayStart 及之后的记录。进货额另带一个笔数（stat 上是「今日进货 ¥2,875
// 共 3 笔」）：**笔 = 单据，不是行也不是件** —— 对照表里 25 件的样张进货单算
// 一笔，销售侧同口径（王姐 352 是 2 个商品行 3 件，记 1 笔），与 recordTerms
// 的 saleCount 单位一致。
// 用 cents/yuan 累加（recordTerms 那一套整数分算法），不用 round2 反复叠加浮点 ——
// 理由和 recordTerms 顶部注释一致：金额都是 round2() 的输出，先转分再累加与先
// 累加再 round2 在这类输入上必然同解；不这样做就会重演那条已钉住的浮点分歧。
// 2b-2b 起 getDashboard 的今日数就来自这里（服务端算，客户端一行都不算）。
//
// **存量亚分金额的店，首页数字会跳一次**：老 getDashboard 用 round2 浮点累加，
// 这里用整数分累加，在亚分金额上必然分岔（1000 × 0.001 → 老 1 新 0；
// 2 × 0.005 → 老 0.02 新 0.01）。这是仓库里已钉住的 D2 分歧，方案有意选了
// 分口径；迁移预检要顺带查一遍哪些店有亚分金额。
//
// 实收 / 未收的口径（G3，展开写在 docs/accounting-vs-policy.md「看板今日五数」）：
//     今日实收 = Σ今日销售单实收 − Σ今日退货单退现金
//     今日未收 = Σ今日销售单欠款 − Σ今日退货单冲欠
// 两个数都**只吃销售单和退货单**：收款（pay）与期初欠款（opening）不进。
// 理由是看板 hero 把三个数并排画成一句话（今日实收 ¥3,860.00 / 今日应收
// ¥4,120.00 · 其中未收 ¥260.00），店主一定会做那个加法，所以
//     实收 + 未收 ≡ 应收（= salesAmount）
// 必须逐分成立。收款没有应收可配，掺进来这句话当场变假。「今天收了昨天的欠款」
// 因此不在这三个数里 —— 它走看板的欠款横幅（totals.receivable），不是丢了。
//
// 未收用「应收 − 实收」写，不用 Σ(应收−实收) 写：两式代数相等，但前者让恒等式
// 由构造成立，后面谁再动分支也拆不散。
//
// settledAmount 与 recordTerms 里的是同一个表达式（销售单取实收、退货单取退现金，
// 都夹在单据金额内），所以这两个数与全店欠款不可能各算一套。
//
// G1（预收）落地后这句要改：recordTerms 改读 creditedAmount（= settledAmount +
// prepayUsed），今日实收**仍读 settledAmount** —— 预收是昨天收的钱，不进今天的抽屉。
// 两者那时同源但不同口径，别再当成一个表达式。口径见 docs/accounting-vs-policy.md。
function todayTotals(records, dayStart) {
  const start = toNumber(dayStart)
  let salesCents = 0
  let saleSettledCents = 0
  let returnsCents = 0
  let returnRefundCents = 0
  let profitCents = 0
  let inCents = 0
  let inCount = 0
  ;(records || []).forEach(function (record) {
    if (toNumber(record && record.createdAt) < start) return
    const type = record && record.type
    if (type === 'out') {
      salesCents += cents(record.amount)
      saleSettledCents += cents(settledAmount(record))
      profitCents += cents(record.profit)
    } else if (type === 'return') {
      returnsCents += cents(record.amount)
      returnRefundCents += cents(settledAmount(record))
      profitCents += cents(record.profit)
    } else if (type === 'in') {
      inCents += cents(record.amount)
      inCount += 1
    }
  })
  const dueCents = salesCents - returnsCents
  const receivedCents = saleSettledCents - returnRefundCents
  return {
    salesAmount: yuan(dueCents),
    receivedAmount: yuan(receivedCents),
    unreceivedAmount: yuan(dueCents - receivedCents),
    profit: yuan(profitCents),
    inAmount: yuan(inCents),
    inCount: inCount
  }
}

function filterProducts(products, keyword, skus) {
  const query = String(keyword || '').trim().toLowerCase()
  if (!query) {
    return products.slice()
  }
  return products.filter(function (item) {
    if (item.name.toLowerCase().indexOf(query) >= 0
      || (item.sku && item.sku.toLowerCase().indexOf(query) >= 0)
      || (item.barcode && item.barcode.toLowerCase().indexOf(query) >= 0)) {
      return true
    }
    return skusOfProduct(skus, item.id).some(function (sku) {
      return (sku.barcode && sku.barcode.toLowerCase().indexOf(query) >= 0)
        || (sku.color && sku.color.toLowerCase().indexOf(query) >= 0)
        || (sku.size && sku.size.toLowerCase().indexOf(query) >= 0)
    })
  })
}

function filterRecords(records, type) {
  if (!type || type === 'all') {
    return records.slice()
  }
  if (type === 'adjust') {
    return records.filter(isAdjust)
  }
  return records.filter(function (item) {
    return item.type === type
  })
}

function summarizeRecords(records) {
  return totalsOf(foldTotalTerms(records))
}

// 一段流水折成时间段汇总。折叠用的是**同一个** foldTotalTerms，所以窗口汇总
// 和全店汇总的口径由构造相同，不存在「两处各写一套」。调用方（云函数的
// getRecordSummary）逐页折叠再相加，和把整段一次折叠逐分相等 —— addTerms 是
// 整数分的逐字段加法，可结合。
function summarizeWindow(records) {
  return windowTotalsOf(foldTotalTerms(records))
}

function computeTotals(records) {
  return summarizeRecords(records)
}

function buildSeed(now, nextId) {
  const templates = [
    { name: '纯牛奶 250ml', sku: 'MK-001', barcode: '690123400001', costPrice: 2.8, salePrice: 4.5, stock: 48, alertQty: 12 },
    { name: '全麦面包', sku: 'BD-002', barcode: '690123400002', costPrice: 5.5, salePrice: 9.9, stock: 8, alertQty: 10 },
    { name: '鸡蛋 30枚', sku: 'EG-003', barcode: '690123400003', costPrice: 16, salePrice: 22.8, stock: 20, alertQty: 6 },
    { name: '矿泉水 550ml', sku: 'WT-004', barcode: '690123400004', costPrice: 0.8, salePrice: 2, stock: 3, alertQty: 24 }
  ]

  const products = templates.map(function (item, index) {
    return createProduct(item, now - (index + 1) * 3600000, nextId())
  })

  const tee = createProduct({
    name: '短袖 T恤',
    sku: 'TS-005',
    costPrice: 28,
    salePrice: 59,
    stock: 0,
    alertQty: 4,
    colors: ['黑色', '白色'],
    sizes: ['M', 'L'],
    specAxis1: '颜色',
    specAxis2: '尺码'
  }, now - 5 * 3600000, nextId())
  // 黑色两格的售价**故意**跟商品档价 59 不同，而且两格之间也不同（69 / 65）。
  // 逐格售价本来就是真功能（product-edit 每格一个售价输入框，applyProductSkus 上面
  // 那行 `row.salePrice != null ? ... : product.salePrice` 就是为它留的口子），但种子
  // 从前四格全填 59 = 档价，于是「单价有没有跟着选中的格走」这件事在夹具上根本分不出
  // 来 —— 2026-09-02「点规格二不刷新单价、按档价记账」的回归就是这么溜过 tests/ui.test.js
  // 的。tests/ui.test.js 的 runSaleMultiSelect 里有一条前提断言钉着这个差值，别改回去。
  const teeApplied = applyProductSkus(tee, [], [
    { color: '黑色', size: 'M', stock: 6, costPrice: 28, salePrice: 69, alertQty: 4 },
    { color: '黑色', size: 'L', stock: 2, costPrice: 28, salePrice: 65, alertQty: 4 },
    { color: '白色', size: 'M', stock: 8, costPrice: 28, salePrice: 59, alertQty: 4 },
    { color: '白色', size: 'L', stock: 5, costPrice: 28, salePrice: 59, alertQty: 4 }
  ], now - 5 * 3600000, nextId)
  products.push(teeApplied.product)

  const hoodie = createProduct({
    name: '卫衣',
    sku: 'HD-006',
    costPrice: 45,
    salePrice: 99,
    stock: 20,
    alertQty: 5,
    colors: ['黑色', '白色', '红色'],
    sizes: ['M', 'L'],
    specAxis1: '颜色',
    specAxis2: '尺码',
    blankProcess: true
  }, now - 6 * 3600000, nextId())
  const hoodieApplied = applyProductSkus(hoodie, teeApplied.skus, null, now - 6 * 3600000, nextId)
  products.push(hoodieApplied.product)

  const customerA = createCustomer({
    name: '张三超市',
    phone: '13800138000',
    address: '建设路12号',
    remark: '月底结账，送货单不要写内部备注'
  }, now - 2 * 86400000, nextId())
  const customerB = createCustomer({
    name: '李记便利',
    phone: '13900139000',
    address: '中山街88号'
  }, now - 86400000, nextId())

  let records = []
  let working = products
  let skus = hoodieApplied.skus

  const saleMilk = applySaleOrder(working, records, {
    items: [{ productId: products[0].id, qty: 6, unitPrice: 4.5 }],
    remark: '示例销售',
    customerId: customerA.id,
    customerName: customerA.name,
    customerPhone: customerA.phone,
    customerAddress: customerA.address,
    paidAmount: 0
  }, now - 40 * 60000, nextId(), nextId, skus)
  working = saleMilk.products
  records = saleMilk.records
  skus = saleMilk.skus

  const payMilk = applyPayment(records, {
    customerId: customerA.id,
    customerName: customerA.name,
    customerPhone: customerA.phone,
    customerAddress: customerA.address,
    amount: 10,
    remark: '示例收款'
  }, now - 32 * 60000, nextId())
  records = payMilk.records

  const saleBread = applySaleOrder(working, records, {
    items: [{ productId: products[1].id, qty: 2, unitPrice: 9.9 }],
    remark: '示例销售',
    customerId: customerB.id,
    customerName: customerB.name,
    customerPhone: customerB.phone,
    customerAddress: customerB.address
  }, now - 25 * 60000, nextId(), nextId, skus)
  working = saleBread.products
  records = saleBread.records
  skus = saleBread.skus

  const blackM = skus.find(function (item) {
    return item.productId === teeApplied.product.id && item.color === '黑色' && item.size === 'M'
  })
  const saleTee = applySaleOrder(working, records, {
    items: [{ productId: teeApplied.product.id, skuId: blackM.id, qty: 1, unitPrice: 59 }],
    remark: '示例销售',
    customerId: customerB.id,
    customerName: customerB.name,
    customerPhone: customerB.phone,
    customerAddress: customerB.address
  }, now - 18 * 60000, nextId(), nextId, skus)
  working = saleTee.products
  records = saleTee.records
  skus = saleTee.skus

  const hoodieWhiteM = skus.find(function (item) {
    return item.productId === hoodieApplied.product.id && item.color === '白色' && item.size === 'M'
  })
  const saleHoodie = applySaleOrder(working, records, {
    items: [{ productId: hoodieApplied.product.id, skuId: hoodieWhiteM.id, qty: 2, unitPrice: 99 }],
    remark: '示例待加工销售',
    customerId: customerB.id,
    customerName: customerB.name,
    customerPhone: customerB.phone,
    customerAddress: customerB.address
  }, now - 16 * 60000, nextId(), nextId, skus)
  working = saleHoodie.products
  records = saleHoodie.records
  skus = saleHoodie.skus

  const purchaseWater = applyPurchase(working, records, {
    productId: products[3].id,
    qty: 12,
    unitPrice: 0.8,
    remark: '示例进货'
  }, now - 10 * 60000, nextId(), skus)

  customerA.lastSaleAt = now - 40 * 60000
  customerB.lastSaleAt = now - 18 * 60000

  return {
    products: purchaseWater.products,
    skus: purchaseWater.skus,
    records: purchaseWater.records,
    customers: [customerA, customerB],
    categories: [
      createCategory({
        name: '纺织',
        names: ['短袖 T恤', '卫衣'],
        specAxis1: '颜色',
        specAxis2: '尺码',
        colors: ['黑色', '白色'],
        sizes: ['M', 'L'],
        productKind: 'finished',
        sharedPrice: true
      }, now - 7 * 3600000, nextId()),
      createCategory({
        name: '日用',
        names: ['纯牛奶', '全麦面包', '矿泉水'],
        productKind: 'plain'
      }, now - 8 * 3600000, nextId())
    ]
  }
}

module.exports = {
  toNumber: toNumber,
  round2: round2,
  startOfDay: startOfDay,
  calcMargin: calcMargin,
  uniqueSpecs: uniqueSpecs,
  specKey: specKey,
  specText: specText,
  specParts: specParts,
  specLabelText: specLabelText,
  productHasSpecs: productHasSpecs,
  specAxis1Name: specAxis1Name,
  specAxis2Name: specAxis2Name,
  specKindTag: specKindTag,
  blankStockLabel: blankStockLabel,
  specSelectHint: specSelectHint,
  skuCombos: skuCombos,
  skusOfProduct: skusOfProduct,
  findSkuBySpec: findSkuBySpec,
  productStockFromSkus: productStockFromSkus,
  skuSummaryText: skuSummaryText,
  isLowStock: isLowStock,
  isBlankProcess: isBlankProcess,
  isBlankSku: isBlankSku,
  findBlankSku: findBlankSku,
  blankAvailability: blankAvailability,
  assertSaleItems: assertSaleItems,
  recordLines: recordLines,
  firstLine: firstLine,
  returnableQty: returnableQty,
  settledAmount: settledAmount,
  creditedAmount: creditedAmount,
  returnCashRefund: returnCashRefund,
  returnedAmountOfSale: returnedAmountOfSale,
  recomputeSaleReturns: recomputeSaleReturns,
  repairReturnSplits: repairReturnSplits,
  createProduct: createProduct,
  updateProduct: updateProduct,
  createSku: createSku,
  updateSku: updateSku,
  applyProductSkus: applyProductSkus,
  SHOP_NAME_MAX: SHOP_NAME_MAX,
  normalizeShopName: normalizeShopName,
  createCustomer: createCustomer,
  updateCustomer: updateCustomer,
  filterCustomers: filterCustomers,
  sortCustomers: sortCustomers,
  createCategory: createCategory,
  updateCategory: updateCategory,
  appendCategoryValue: appendCategoryValue,
  filterCategories: filterCategories,
  categoryKindTag: categoryKindTag,
  skuPricesMatch: skuPricesMatch,
  summarizeCustomerAccount: summarizeCustomerAccount,
  summarizeAllCustomerAccounts: summarizeAllCustomerAccounts,
  getTotalReceivable: getTotalReceivable,
  emptyTerms: emptyTerms,
  recordTerms: recordTerms,
  addTerms: addTerms,
  accountOf: accountOf,
  totalsOf: totalsOf,
  windowTotalsOf: windowTotalsOf,
  foldAccountTerms: foldAccountTerms,
  foldTotalTerms: foldTotalTerms,
  applyTermsDelta: applyTermsDelta,
  receivableDelta: receivableDelta,
  assertAccountsValid: assertAccountsValid,
  assertReceivableValid: assertReceivableValid,
  isOpening: isOpening,
  isAdjust: isAdjust,
  isInboundStock: isInboundStock,
  adjustReasons: adjustReasons,
  adjustReasonAllowed: adjustReasonAllowed,
  adjustTypeText: adjustTypeText,
  applyPurchase: applyPurchase,
  applySaleOrder: applySaleOrder,
  applyConvert: applyConvert,
  applyProcess: applyProcess,
  applyAdjust: applyAdjust,
  applyReturn: applyReturn,
  applyReturnOrder: applyReturnOrder,
  findSaleLine: findSaleLine,
  orderProductTitle: orderProductTitle,
  needsRecordMigration: needsRecordMigration,
  recordGroups: recordGroups,
  migrateRecordShape: migrateRecordShape,
  receivableAt: receivableAt,
  applyPayment: applyPayment,
  applyOpening: applyOpening,
  updateRecord: updateRecord,
  deleteRecord: deleteRecord,
  getDashboard: getDashboard,
  todayTotals: todayTotals,
  filterProducts: filterProducts,
  filterRecords: filterRecords,
  summarizeRecords: summarizeRecords,
  summarizeWindow: summarizeWindow,
  computeTotals: computeTotals,
  buildSeed: buildSeed
}
