declare module "bun" {
  namespace Serve {
    interface UnixServeOptions<WebSocketData> {
      idleTimeout?: number;
    }
  }
}

export {};
