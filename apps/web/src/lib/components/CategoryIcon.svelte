<script lang="ts">
  import {
    Bike,
    Briefcase,
    Car,
    Coffee,
    CreditCard,
    Dumbbell,
    Fuel,
    GraduationCap,
    HeartPulse,
    Home,
    Laptop,
    Navigation,
    Pill,
    Plane,
    PlayCircle,
    ShoppingBag,
    ShoppingCart,
    Tag,
    TrendingUp,
    Tv,
    Utensils,
    Wallet,
    Zap
  } from 'lucide-svelte';
  import { cn } from '$lib/utils';

  let {
    icon = 'tag',
    color = '#64748B',
    size = 'md',
    class: className = ''
  }: {
    icon?: string;
    color?: string;
    size?: 'sm' | 'md' | 'lg';
    class?: string;
  } = $props();

  const iconMap = {
    utensils: Utensils,
    'shopping-cart': ShoppingCart,
    bike: Bike,
    coffee: Coffee,
    car: Car,
    navigation: Navigation,
    fuel: Fuel,
    'heart-pulse': HeartPulse,
    pill: Pill,
    dumbbell: Dumbbell,
    home: Home,
    zap: Zap,
    tv: Tv,
    'play-circle': PlayCircle,
    briefcase: Briefcase,
    laptop: Laptop,
    'trending-up': TrendingUp,
    'shopping-bag': ShoppingBag,
    'graduation-cap': GraduationCap,
    plane: Plane,
    wallet: Wallet,
    'credit-card': CreditCard,
    tag: Tag
  } as const;

  const IconComponent = $derived(iconMap[icon as keyof typeof iconMap] ?? Tag);

  const boxSize = $derived(
    size === 'sm' ? 'h-8 w-8' : size === 'lg' ? 'h-12 w-12' : 'h-10 w-10'
  );
  const svgSize = $derived(size === 'sm' ? 'h-4 w-4' : size === 'lg' ? 'h-5 w-5' : 'h-4.5 w-4.5');
</script>

<span
  class={cn('inline-flex shrink-0 items-center justify-center rounded-xl', boxSize, className)}
  style:background-color={`${color}1F`}
  style:color={color}
>
  <IconComponent class={svgSize} />
</span>
