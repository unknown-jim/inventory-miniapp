Component({
  properties: { receipt: Object },
  methods: {
    finish() { this.triggerEvent('finish') }
  }
})
