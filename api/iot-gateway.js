import { iotGatewayHandler, iotGatewaysHandler } from '../server/iot-gateway.js';

const device = iotGatewayHandler();
const admin = iotGatewaysHandler();

// One function serves both paths within the project's function limit.
export default function gatewayRoutes(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const adminRoute =
    url.pathname === '/api/iot-gateways' || url.searchParams.get('gateway_admin') === '1';
  return (adminRoute ? admin : device)(req, res);
}
