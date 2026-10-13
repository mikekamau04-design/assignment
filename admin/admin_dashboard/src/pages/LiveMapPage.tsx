import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { MapLegend, MapView, type MapPin, type PinTone } from '../components/MapView';
import { Card, ErrorBox, PageHeader, Select } from '../components/ui';
import { count, dateTime, label } from '../lib/format';
import { useCounties } from '../lib/useCounties';

interface ShopPin {
  id: string;
  name: string;
  vendorId: string;
  category: string;
  county: string;
  address: string;
  location: { lat: number; lng: number };
  state: 'LIVE' | 'CLOSED' | 'PENDING' | 'SUSPENDED';
}
interface RiderPin {
  id: string;
  fullName: string;
  availability: string;
  vehicle: { type: string; plateNumber: string | null };
  location: { lat: number; lng: number; recordedAt: string };
  stale: boolean;
}

const SHOP_TONE: Record<ShopPin['state'], PinTone> = { LIVE: 'good', CLOSED: 'neutral', PENDING: 'warn', SUSPENDED: 'bad' };
const SHOP_TEXT: Record<ShopPin['state'], string> = { LIVE: 'Taking orders', CLOSED: 'Closed', PENDING: 'Waiting for approval', SUSPENDED: 'Suspended' };

/**
 * Every shop and branch, and the riders who are online, on an OpenStreetMap map.
 * Riders appear only while online (their position is not shown when offline),
 * and customers' addresses are never shown here.
 */
export function LiveMapPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const counties = useCounties();
  const [countyId, setCountyId] = useState('');
  const query = { countyId: countyId || undefined };
  const shops = useQuery({
    queryKey: ['map-shops', query],
    queryFn: () => api.get<ShopPin[]>('/admin/vendors/map', query),
    enabled: can('vendors.view'),
    refetchInterval: 60_000,
  });
  const riders = useQuery({
    queryKey: ['map-riders', query],
    queryFn: () => api.get<RiderPin[]>('/admin/riders/map', query),
    enabled: can('riders.track'),
    refetchInterval: 30_000,
  });

  const pins: MapPin[] = [
    ...(shops.data ?? []).map((s) => ({
      id: `s-${s.id}`,
      lat: s.location.lat,
      lng: s.location.lng,
      kind: 'shop' as const,
      tone: SHOP_TONE[s.state],
      title: s.name,
      detail: `${s.category} · ${SHOP_TEXT[s.state]} · ${s.address}`,
      onClick: can('vendors.approve') ? () => navigate(`/vendors/${s.vendorId}`) : undefined,
    })),
    ...(riders.data ?? []).map((r) => ({
      id: `r-${r.id}`,
      lat: r.location.lat,
      lng: r.location.lng,
      kind: 'rider' as const,
      tone: (r.stale ? 'neutral' : 'good') as PinTone,
      title: r.fullName,
      detail: `${label(r.availability)} · ${label(r.vehicle.type)}${r.vehicle.plateNumber ? ` ${r.vehicle.plateNumber}` : ''} · seen ${dateTime(r.location.recordedAt)}`,
    })),
  ];
  const byState = (st: ShopPin['state']) => (shops.data ?? []).filter((s) => s.state === st).length;

  return (
    <>
      <PageHeader
        title="Live map"
        subtitle="Every shop and branch, and the riders who are online right now. Map data © OpenStreetMap contributors. Customers' addresses are never shown here."
        actions={<Select value={countyId} onChange={setCountyId} placeholder="All counties" options={counties} ariaLabel="County" />}
      />
      {shops.error ? <ErrorBox error={shops.error} onRetry={() => void shops.refetch()} /> : null}
      {riders.error ? <ErrorBox error={riders.error} onRetry={() => void riders.refetch()} /> : null}
      <Card>
        <MapView pins={pins} height="min(70vh, 640px)" label="Map of shops and online riders" fitKey={`${countyId}-${(shops.data ?? []).length}`} />
        <MapLegend
          items={[
            { kind: 'shop', tone: 'good', text: `Taking orders (${count(byState('LIVE'))})` },
            { kind: 'shop', tone: 'neutral', text: `Closed (${count(byState('CLOSED'))})` },
            { kind: 'shop', tone: 'warn', text: `Waiting for approval (${count(byState('PENDING'))})` },
            { kind: 'shop', tone: 'bad', text: `Suspended (${count(byState('SUSPENDED'))})` },
            ...(can('riders.track') ? [{ kind: 'rider' as const, tone: 'good' as PinTone, text: `Riders online (${count((riders.data ?? []).length)})` }] : []),
          ]}
        />
      </Card>
    </>
  );
}
